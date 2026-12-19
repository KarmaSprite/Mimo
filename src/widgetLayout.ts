import { invoke, isTauri } from '@tauri-apps/api/core';
import { useLayoutEffect, useRef, useState } from 'react';

type Layout = { height: number; courseStart: number | null };
type Mode = 'next' | 'capsule';

// The production CSS optimizer can serialize 260ms as .26s.
function widgetDuration(node: HTMLElement) {
  const value = getComputedStyle(node).getPropertyValue('--motion-widget').trim();
  const time = /^(\d*\.?\d+)(ms|s)$/i.exec(value);
  if (!time) return 260;
  return Number(time[1]) * (time[2].toLowerCase() === 's' ? 1000 : 1);
}

// Keep at most one native resize in flight. Only the newest frame can follow it.
export function layoutWriter(send: (layout: Layout) => Promise<unknown>) {
  let pending: { layout: Layout; failed: () => void } | undefined;
  let busy = false;
  async function flush() {
    if (busy) return;
    busy = true;
    while (pending) {
      const next = pending;
      pending = undefined;
      try { await send(next.layout); }
      catch { if (!pending) next.failed(); }
    }
    busy = false;
  }
  return {
    put(layout: Layout, failed: () => void) {
      pending = { layout, failed };
      void flush();
    },
    cancel() { pending = undefined; },
  };
}

export function useWidgetLayout(mode: Mode | 'wide' | 'quick', loading: boolean,
  courseStart: number | null, reduced: boolean, setError: (message: string) => void) {
  const content = useRef<HTMLDivElement>(null);
  const layout = useRef<{ height: number; target: number; mode: Mode } | null>(null);
  const [writer] = useState(() => layoutWriter((args) => invoke('float_layout', args)));
  const [retain, setRetain] = useState(false);

  useLayoutEffect(() => {
    const node = content.current;
    if (!node || !isTauri() || loading || mode === 'wide' || mode === 'quick') {
      layout.current = null;
      setRetain(false);
      return;
    }
    const scroll = node.parentElement!;
    const expanded = mode === 'next';
    if (expanded) setRetain(true);
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let disposed = false;
    let frame = 0;
    let fallback: number | undefined;
    function cancelTick() {
      if (frame) cancelAnimationFrame(frame);
      window.clearTimeout(fallback);
      fallback = undefined;
      frame = 0;
    }
    let target = 0;
    let last = 0;

    function report(height: number) {
      if (last === height) return;
      // The native window rounds each logical pixel. Skip intermediate frames
      // that cannot advance the edge visibly; always send the exact endpoint.
      if (last && height !== target && Math.abs(last - height) < 2) return;
      last = height;
      layout.current = { height, target, mode: expanded ? 'next' : 'capsule' };
      writer.put({ height, courseStart }, () => {
        if (!disposed) setError('暂时无法调整悬浮窗。');
      });
    }

    const finish = () => {
      cancelTick();
      if (target) {
        report(target);
        if (layout.current) layout.current.target = target;
      }
      if (!expanded) scroll.scrollTop = 0;
      delete scroll.dataset.moving;
      setRetain(expanded);
    };

    const sync = () => {
      // Measure the folded layout without painting it. Keep departing rows
      // mounted, inert and fading until the native edge catches up.
      const top = scroll.scrollTop;
      if (!expanded) node.dataset.measuring = '';
      const measured = Math.ceil(node.getBoundingClientRect().height);
      delete node.dataset.measuring;
      if (top) scroll.scrollTop = top;
      if (!measured) { setRetain(expanded); return; }
      const height = Math.min(500, Math.max(74, measured));
      if (height === target) return;
      target = height;
      const previous = layout.current;
      // Follow a row already animating its own height without a second easing pass.
      // A discrete insert, focus strip or late measurement still moves the native edge.
      const sameMode = previous?.mode === mode;
      const flowing = sameMode && (!!node.querySelector('.float-note:has(input:checked)') ||
        Math.abs(height - previous.height) < 5);
      if (!previous || flowing || previous.height === height || reduced || media?.matches ||
          document.hidden || typeof requestAnimationFrame !== 'function') {
        finish();
        return;
      }
      // Reverse from the most recent edge. A partial trip needs less time
      // than a full one, even after several changes of direction.
      const distance = Math.abs(height - previous.height);
      const span = Math.max(distance, Math.abs(height - previous.target));
      const duration = widgetDuration(node) * (sameMode ? .66 : (expanded ? 1 : .86) * Math.sqrt(distance / span));
      if (!duration) { finish(); return; }
      cancelTick();
      // The first WebView frame after idle can arrive well after the click.
      // Move the native edge during measurement and never skip the opening
      // part of the gesture just because that first callback was late.
      const start = performance.now();
      let previousTime = start;
      let elapsed = 0;
      scroll.dataset.moving = '';
      const tick = (time: number) => {
        const delta = Math.max(0, time - previousTime);
        previousTime = Math.max(previousTime, time);
        elapsed += Math.min(delta, 32);
        const progress = time - start > duration * 2 ? 1 : Math.min(1, elapsed / duration);
        // Ease out without overshooting the measured bounds. A departing list should
        // finish a little sooner, keeping its bottom edge close to the last fading row.
        const remaining = (1 - progress) ** 2 * (1 + (expanded ? .85 : .5) * progress);
        report(Math.round(height + (previous.height - height) * remaining));
        if (!expanded && top) scroll.scrollTop = top * remaining;
        if (progress >= 1) { finish(); return; }
        // During native window resizes Windows can withhold a paint. Only
        // while moving, allow a delayed clock to substitute for that frame.
        // Whichever fires first cancels the other before scheduling again.
        frame = requestAnimationFrame(next => {
          window.clearTimeout(fallback);
          fallback = undefined;
          tick(next);
        });
        fallback = window.setTimeout(() => {
          cancelAnimationFrame(frame);
          tick(performance.now());
        }, 32);
      };
      tick(start + Math.min(12, duration / 4));
    };
    const settle = () => { if (document.hidden || media?.matches) finish(); };
    // If the last rows are still moving when the pointer reaches
    // them, settle at the measured edge before hit testing another frame.
    const onRead = (event: Event) => {
      if (expanded && frame && event.target instanceof Element && !event.target.closest('.float-bar')) finish();
    };
    scroll.addEventListener('pointerdown', onRead, true);
    const onScrollIntent = () => {
      // Release the wheel to the user as soon as they start reading the longer list.
      if (expanded && frame) finish();
    };
    scroll.addEventListener('wheel', onScrollIntent, { passive: true });
    sync();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
    observer?.observe(node);
    media?.addEventListener?.('change', settle);
    document.addEventListener('visibilitychange', settle);
    return () => {
      disposed = true;
      cancelTick();
      delete scroll.dataset.moving;
      scroll.removeEventListener('wheel', onScrollIntent);
      scroll.removeEventListener('pointerdown', onRead, true);
      observer?.disconnect();
      media?.removeEventListener?.('change', settle);
      document.removeEventListener('visibilitychange', settle);
      writer.cancel();
    };
  }, [mode, loading, courseStart, reduced, setError, writer]);
  return { content, closing: retain && mode === 'capsule' };
}
