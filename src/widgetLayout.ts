import { invoke, isTauri } from '@tauri-apps/api/core';
import { useLayoutEffect, useRef, useState } from 'react';

type Layout = { height: number; courseStart: number | null };
type Mode = 'next' | 'capsule';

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
  const layout = useRef<{ height: number; mode: Mode } | null>(null);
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
      layout.current = { height, mode: expanded ? 'next' : 'capsule' };
      writer.put({ height, courseStart }, () => {
        if (!disposed) setError('暂时无法调整悬浮窗。');
      });
    }

    const finish = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      if (target) report(target);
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
      if (!previous || previous.mode === mode || previous.height === height
        || reduced || media?.matches || document.hidden || typeof requestAnimationFrame !== 'function') {
        finish();
        return;
      }
      if (frame) cancelAnimationFrame(frame);
      const start = performance.now();
      const duration = parseFloat(getComputedStyle(node).getPropertyValue('--motion-widget')) || 320;
      scroll.dataset.moving = '';
      const tick = (time: number) => {
        const left = Math.max(0, Math.min(1, 1 - (time - start) / duration));
        const remaining = left * left * left;
        report(Math.round(height + (previous.height - height) * remaining));
        if (!expanded && top) scroll.scrollTop = top * remaining;
        if (left > 0) frame = requestAnimationFrame(tick);
        else finish();
      };
      frame = requestAnimationFrame(tick);
    };
    const settle = () => { if (document.hidden || media?.matches) finish(); };
    sync();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
    observer?.observe(node);
    media?.addEventListener?.('change', settle);
    document.addEventListener('visibilitychange', settle);
    return () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      delete scroll.dataset.moving;
      observer?.disconnect();
      media?.removeEventListener?.('change', settle);
      document.removeEventListener('visibilitychange', settle);
      writer.cancel();
    };
  }, [mode, loading, courseStart, reduced, setError, writer]);
  return { content, closing: retain && mode === 'capsule' };
}
