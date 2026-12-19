import { TimeDigits } from './TimeDigits';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { CalendarDays, ChartNoAxesColumn, House, NotebookPen, PanelLeft, Settings, Timer } from 'lucide-react';
import { clockDuration } from './clock';
import type { ScheduleItem } from './schedule';

type Destination = 'today' | 'schedule' | 'notes' | 'focus' | 'stats' | 'settings';
const links = [
  ['today', '今天', House], ['schedule', '日程', CalendarDays], ['notes', '备忘', NotebookPen],
  ['focus', '专注', Timer], ['stats', '统计', ChartNoAxesColumn], ['settings', '设置', Settings],
] as const;

export function Navigation({ current, narrow, toggle, choose, unread }: {
  unread?: boolean;
  current: Destination; narrow: boolean; toggle: () => void; choose: (next: Destination) => void;
}) {
  const index = links.findIndex(([id]) => id === current);
  const track = useRef<HTMLDivElement>(null);
  // Reflow the columns just once. Only translate live content, never scale text.
  const before = useRef<{ node: HTMLElement; x: number; width: number }[]>([]);
  const moving = useRef<Animation[]>([]);
  function stopRail() {
    moving.current.forEach(animation => animation.cancel());
    moving.current = [];
  }
  function resizeRail() {
    before.current = [];
    const shell = track.current?.closest('.desktop-shell');
    if (shell && !document.hidden && document.documentElement.dataset.motion !== 'reduced'
      && !window.matchMedia?.('(prefers-reduced-motion: reduce), (forced-colors: active)').matches) {
      const elements = shell.querySelectorAll<HTMLElement>(
        '.nav-toggle, .nav-track, .mimo-nav button:not(.nav-toggle) > svg, ' +
        ':scope > :is(.agenda,.activity-page,.main-workspace,.understanding-settings):not([hidden])',
      );
      before.current = Array.from(elements, node => {
        const { x, width } = node.getBoundingClientRect();
        return { node, x, width };
      });
    }
    // Measure the presented position before cancelling an interrupted transition.
    stopRail();
    toggle();
  }
  useLayoutEffect(() => {
    const initial = before.current;
    before.current = [];
    if (!initial.length) return;
    const final = initial.map(({ node }) => node.getBoundingClientRect());
    for (const [i, { node, x, width }] of initial.entries()) {
      const rect = final[i];
      if (!rect.width || !node.animate) continue;
      const dx = x - rect.x;
      const trackOnly = node === track.current;
      if (Math.abs(dx) < .5 && (!trackOnly || width === rect.width)) continue;
      const frames = trackOnly
        ? [{ transformOrigin: 'left', transform: 'scaleX(' + width / rect.width + ')' },
           { transformOrigin: 'left', transform: 'scaleX(1)' }]
        : [{ translate: dx + 'px 0' }, { translate: '0px 0' }];
      const distance = trackOnly ? Math.abs(width - rect.width) : Math.abs(dx);
      const duration = Math.min(215, 95 + distance * 1.35);
      moving.current.push(node.animate(frames, { duration, easing: 'cubic-bezier(.18,.78,.22,1)' }));
    }
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce), (forced-colors: active)');
    const stopIfNeeded = () => {
      if (document.hidden || media?.matches || document.documentElement.dataset.motion === 'reduced') stopRail();
    };
    const changes = new MutationObserver(stopIfNeeded);
    changes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    media?.addEventListener?.('change', stopIfNeeded);
    document.addEventListener('visibilitychange', stopIfNeeded);
    let active = true;
    function release() {
      active = false;
      changes.disconnect();
      media?.removeEventListener?.('change', stopIfNeeded);
      document.removeEventListener('visibilitychange', stopIfNeeded);
      stopRail();
    }
    void Promise.allSettled(moving.current.map(animation => animation.finished)).then(() => {
      if (active) release();
    });
    return release;
  }, [narrow]);
  const last = useRef(index);
  useLayoutEffect(() => {
    const element = track.current;
    const from = last.current;
    last.current = index;
    if (!element || from === index) return;
    // Never sweep the highlight through unrelated destinations or the settings gap.
    const jump = Math.abs(index - from) > 1 || Math.max(index, from) === links.length - 1;
    element.dataset.direction = index < from ? 'up' : 'down';
    // Consecutive long jumps need a fresh arrival, even in the same direction.
    if (jump) element.dataset.jump = element.dataset.jump === 'a' ? 'b' : 'a';
    else delete element.dataset.jump;
  }, [index]);
  return <nav className="mimo-nav" aria-label="主导航" onKeyDown={event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled:not(.nav-toggle)'));
    const at = items.indexOf(event.target as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
      (at + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
    items[next].focus({ preventScroll: true });
  }}>
    <div ref={track} aria-hidden="true" className="nav-track" data-pinned={current === 'settings' || undefined}
      style={{ '--nav-index': index } as CSSProperties} />
    <button type="button" className="nav-toggle" title={narrow ? '展开导航' : '收起导航'}
      aria-label={narrow ? '展开导航' : '收起导航'} aria-expanded={!narrow} onClick={resizeRail}>
      <PanelLeft size={17} />
    </button>
    {links.map(([id, name, Icon]) => <button key={id} type="button" className={'nav-' + id}
      data-unread={id === 'stats' && unread || undefined}
      aria-description={id === 'stats' && unread ? '有新勋章' : undefined}
      aria-label={name} title={id === 'stats' && unread ? '统计 · 有新勋章' : narrow ? name : undefined} aria-current={current === id ? 'page' : undefined}
      onClick={() => choose(id)}>
      <Icon size={19} /><span>{name}</span>
    </button>)}
  </nav>;
}

// Only the time label and progress track update every second. The two lists stay put.
export function CurrentTime({ item, running, threshold, onBoundary }: {
  item: ScheduleItem; running: boolean; threshold: number; onBoundary: (time: number) => void;
}) {
  const [time, setTime] = useState(Date.now);
  const start = item.startMs ?? 0;
  const end = running ? item.endMs ?? start : start;
  const near = running || (threshold > 0 && end - time <= threshold * 60_000);
  useEffect(() => {
    let timer = 0;
    function update() {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const now = Date.now();
      if (now >= end) { onBoundary(now); return; }
      setTime(now);
      const untilThreshold = end - now - threshold * 60_000;
      const interval = running || (threshold && untilThreshold <= 0) ? 1000 : 60_000;
      timer = window.setTimeout(update, Math.min((end - now) % interval || interval, end - now, untilThreshold > 0 ? untilThreshold : Infinity));
    }
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('focus', update);
    window.addEventListener('pageshow', update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('focus', update);
      window.removeEventListener('pageshow', update);
    };
  }, [running, threshold, end, onBoundary]);
  const progress = Math.min(1, Math.max(0, (time - start) / Math.max(1, end - start)));
  return <>
    <div className="current-status" data-running={running}>
      <i />{running ? '现在 · 进行中' : '下一项'}
      {near && <div className="current-remaining">
        <small>{running ? '剩余' : '距开始'}</small><time data-long={end - time > 5_999_000 || undefined}><TimeDigits value={clockDuration(end - time)} /></time>
      </div>}
    </div>
    {running && <div className="current-track" aria-hidden="true"><i style={{ transform: 'scaleX(' + progress + ')' }} /></div>}
  </>;
}
