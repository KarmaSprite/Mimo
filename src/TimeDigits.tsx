import { memo, useLayoutEffect, useRef } from 'react';

// The clock stays one readable value. Only changed columns move, never the separator.
const Digit = memo(function Digit({ value }: { value: string }) {
  const node = useRef<HTMLElement>(null);
  const previous = useRef(value);
  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = value;
    const el = node.current;
    if (old === value || !el?.animate || document.hidden || document.documentElement.dataset.motion === 'reduced'
        || window.matchMedia?.('(prefers-reduced-motion: reduce), (forced-colors: active)').matches) return;
    const tween = el.animate([{ opacity: .76, translate: '0 -.075em' }, { opacity: 1, translate: '0 0' }],
      { duration: 175, easing: 'cubic-bezier(.18,.78,.22,1)' });
    const stop = () => tween.cancel();
    const cleanup = () => document.removeEventListener('visibilitychange', stop);
    tween.onfinish = cleanup;
    document.addEventListener('visibilitychange', stop, { once: true });
    return () => { cleanup(); stop(); };
  }, [value]);
  return <i ref={node}>{value}</i>;
});

export function TimeDigits({ value }: { value: string }) {
  if (!/^\d+:\d\d$/.test(value)) return <>{value}</>;
  return <span className="time-digits">{Array.from(value, (character, index) =>
    character === ':' ? character : <Digit key={value.length - index} value={character} />)}</span>;
}
