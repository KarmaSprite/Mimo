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
    let target = 0;
    let last = 0;

    function report(height: number) {
      if (last === height) return;
      last = height;
      layout.current = { height, target, mode: expanded ? 'next' : 'capsule' };
      writer.put({ height, courseStart }, () => {
        if (!disposed) setError('暂时无法调整悬浮窗。');
      });
    }

    const finish = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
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
      const duration = widgetDuration(node) * (sameMode ? .66 : Math.sqrt(distance / span));
      if (!duration) { finish(); return; }
      if (frame) cancelAnimationFrame(frame);
      const start = performance.now();
      scroll.dataset.moving = '';
      const tick = (time: number) => {
        const progress = Math.max(0, Math.min(1, (time - start) / duration));
        const remaining = (1 - progress) ** 2 * (1 + progress);
        report(Math.round(height + (previous.height - height) * remaining));
        if (!expanded && top) scroll.scrollTop = top * remaining;
        if (progress < 1) frame = requestAnimationFrame(tick);
        else finish();
      };
      frame = requestAnimationFrame(tick);
    };
    const settle = () => { if (document.hidden || media?.matches) finish(); };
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
      if (frame) cancelAnimationFrame(frame);
      delete scroll.dataset.moving;
      scroll.removeEventListener('wheel', onScrollIntent);
      observer?.disconnect();
      media?.removeEventListener?.('change', settle);
      document.removeEventListener('visibilitychange', settle);
      writer.cancel();
    };
  }, [mode, loading, courseStart, reduced, setError, writer]);
  return { content, closing: retain && mode === 'capsule' };
}
