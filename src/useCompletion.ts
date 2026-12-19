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
    if (!item.sourceId || writing.has(item.sourceId) || inflight.current.has(item.id)) return;
    // Disabling a checked input can move focus to the document before the write returns.
    const active = document.activeElement;
    const ownedFocus = !!row && row.contains(active);
    const scope = row?.closest('.agenda-scroll, .float-content');
    const restore = () => ownedFocus && row?.isConnected && !row.closest('[inert], [hidden]') &&
      (document.activeElement === active || document.activeElement === document.body);
    inflight.current.add(item.id);
    writing.add(item.sourceId);
    setSaving((prev) => new Map(prev).set(item.id, item.sourceRev ?? item.rev));
    const started = performance.now();
    try {
      try {
        await complete(item);
      } catch (error) {
        fail(error);
        if (ownedFocus) window.setTimeout(() => {
          if (restore() && active instanceof HTMLElement) active.focus({ preventScroll: true });
        });
        return;
      }
      if (row?.isConnected && typeof row.animate === 'function' && row.offsetHeight && document.documentElement.dataset.motion !== 'reduced'
          && !window.matchMedia('(prefers-reduced-motion: reduce)').matches && !document.hidden) {
        try {
          // Fold the heading with its last row. Collapse the inter-group space too.
          const group = row.closest<HTMLElement>('.agenda-group');
          const last = group != null && row.parentElement?.childElementCount === 1;
          const leaving = last && group ? group : row;
          const style = getComputedStyle(leaving);
          const gap = last && group && !group.previousElementSibling && group.nextElementSibling
            ? parseFloat(getComputedStyle(group.nextElementSibling).marginTop) || 0 : 0;
          const animation = leaving.animate([
            { overflow: 'hidden', minHeight: '0', height: leaving.offsetHeight + 'px', opacity: 1,
              paddingBlock: style.paddingBlock, marginTop: style.marginTop, marginBottom: style.marginBottom },
            { overflow: 'hidden', minHeight: '0', height: '0px', opacity: 0,
              paddingBlock: '0px', marginTop: '0px', marginBottom: -gap + 'px' },
          ], { duration: 205, delay: Math.max(0, 175 - (performance.now() - started)),
            easing: 'cubic-bezier(.26,.64,.29,1)', fill: 'forwards' });
          const cancel = () => animation.cancel();
          // The surrounding group can survive if another item arrives during the write.
          void animation.finished.then(() => {
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(cancel);
          }, () => undefined);
          const timer = window.setTimeout(cancel, 440);
          document.addEventListener('visibilitychange', cancel, { once: true });
          try { await animation.finished; } finally {
            window.clearTimeout(timer);
            document.removeEventListener('visibilitychange', cancel);
          }
        } catch { /* Interruption cannot undo an accepted archive. */ }
      }
      if (restore() && scope) {
        const checks = Array.from(scope.querySelectorAll<HTMLInputElement>('.agenda-check input, .float-note input'));
        const index = checks.findIndex(el => row?.contains(el));
        const next = [...checks.slice(index + 1), ...checks.slice(0, index).reverse()]
          .find(el => !el.disabled && !el.closest('[inert], [hidden]') && !row?.contains(el));
        const fallback = scope.closest('.agenda-right')?.querySelector<HTMLElement>('.shelf-trigger, .entry textarea')
          ?? scope.querySelector<HTMLElement>('.float-home')
          ?? scope.closest('.agenda-left')?.querySelector<HTMLElement>('.add-schedule');
        (next ?? fallback)?.focus({ preventScroll: true });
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
