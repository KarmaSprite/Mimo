import { useRef, useState } from 'react';
import type { ScheduleItem } from './schedule';

// The change notification can arrive before the command returns. The owner
// handles its own archive after the checkmark settles. Other windows refresh.
const writing = new Set<string>();
export function localCompletion(id: string, masked: boolean) {
  return !masked && writing.has(id);
}

export function useCompletion(complete: (item: ScheduleItem) => Promise<void>) {
  const [saving, setSaving] = useState(new Map<string, number>());
  const inflight = useRef(new Set<string>());

  async function archive(item: ScheduleItem, row: HTMLElement | null, success: () => void, fail: (reason: unknown) => void) {
    if (inflight.current.has(item.id) || !item.sourceId) return;
    inflight.current.add(item.id);
    writing.add(item.sourceId);
    setSaving((prev) => new Map(prev).set(item.id, item.sourceRev ?? item.rev));
    const started = performance.now();
    try {
      try {
        await complete(item);
      } catch (error) {
        fail(error);
        return;
      }
      if (row?.isConnected && row.animate && row.offsetHeight && document.documentElement.dataset.motion !== 'reduced'
          && !window.matchMedia('(prefers-reduced-motion: reduce)').matches && !document.hidden) {
        const animation = row.animate([ { overflow: 'hidden', height: row.offsetHeight + 'px', opacity: 1 },
          { height: '0px', opacity: 0, overflow: 'hidden' },
        ], { duration: 205, delay: Math.max(0, 105 - (performance.now() - started)), easing: 'cubic-bezier(.22,.72,.28,1)' });
        // Hidden WebViews may suspend their animation timeline.
        await Promise.race([animation.finished.catch(() => {}), new Promise((resolve) => window.setTimeout(resolve, 360))]);
      }
      success();
    } finally {
      writing.delete(item.sourceId);
      inflight.current.delete(item.id);
      setSaving((prev) => {
        const next = new Map(prev);
        next.delete(item.id);
        return next;
      });
    }
  }

  return { archive, pending: (item: ScheduleItem) => saving.get(item.id) === (item.sourceRev ?? item.rev) };
}
