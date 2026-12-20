import { useCallback, useLayoutEffect, useRef, useState } from 'react';

// Hold the outgoing surface just long enough to reverse the CSS transition.
// Offscreen or invalidated data never enters the exit phase.
export function useSurface<T>(current: T | null, valid = true) {
  const [last, setLast] = useState<T | null>(null);
  const [discarded, setDiscarded] = useState(false);
  const open = current !== null;
  const previous = useRef(open);
  useLayoutEffect(() => {
    if (open) {
      setLast(current);
      if (!previous.current) setDiscarded(false);
    }
    previous.current = open;
  }, [current, open]);
  useLayoutEffect(() => {
    if (open || last === null) return;
    const finish = () => setLast(null);
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce), (forced-colors: active)');
    const motionOff = () => document.documentElement.dataset.motion === 'reduced' || media?.matches;
    if (!valid || discarded || document.hidden || typeof Element.prototype.animate !== 'function' ||
        motionOff()) {
      finish();
      return;
    }
    const timer = window.setTimeout(finish, 160);
    // A disabled CSS transition must not leave an inert menu painted over the page.
    const interrupt = () => { if (motionOff()) finish(); };
    const observer = new MutationObserver(interrupt);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    media?.addEventListener?.('change', interrupt);
    document.addEventListener('visibilitychange', finish);
    window.addEventListener('blur', finish);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      media?.removeEventListener?.('change', interrupt);
      document.removeEventListener('visibilitychange', finish);
      window.removeEventListener('blur', finish);
    };
  }, [open, last, valid, discarded]);
  const dismissNow = useCallback(() => setDiscarded(true), []);
  return {
    shown: current ?? (valid && !discarded ? last : null),
    dismissNow,
    surface: { 'data-surface': open ? 'open' : 'closing', inert: !open, 'aria-hidden': !open || undefined },
  };
}
