import { useEffect, useState } from 'react';
import { CalendarDays, ChartNoAxesColumn, House, NotebookPen, PanelLeft, Settings, Timer } from 'lucide-react';
import { localTime } from './dates';
import { clockDuration } from './clock';
import type { ScheduleItem } from './schedule';

type Destination = 'today' | 'schedule' | 'notes' | 'focus' | 'stats' | 'settings';
const links = [
  ['today', '今天', House], ['schedule', '日程', CalendarDays], ['notes', '备忘', NotebookPen],
  ['focus', '专注', Timer], ['stats', '统计', ChartNoAxesColumn], ['settings', '设置', Settings],
] as const;

export function Navigation({ current, narrow, toggle, choose }: {
  current: Destination; narrow: boolean; toggle: () => void; choose: (next: Destination) => void;
}) {
  return <nav className="mimo-nav" aria-label="主导航">
    <button type="button" className="nav-toggle" title={narrow ? '展开导航' : '收起导航'}
      aria-label={narrow ? '展开导航' : '收起导航'} aria-expanded={!narrow} onClick={toggle}>
      <PanelLeft size={17} />
    </button>
    {links.map(([id, name, Icon]) => <button key={id} type="button" className={'nav-' + id}
      aria-label={name} title={name} aria-current={current === id ? 'page' : undefined}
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
      const interval = running || (threshold && end - now <= threshold * 60_000) ? 1000 : 60_000;
      const untilThreshold = end - now - threshold * 60_000;
      timer = window.setTimeout(update, Math.min(interval - now % interval, end - now, untilThreshold > 0 ? untilThreshold : Infinity));
    }
    update();
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [running, threshold, end, onBoundary]);
  const progress = Math.min(1, Math.max(0, (time - start) / Math.max(1, end - start)));
  return <>
    <div className="current-status" data-running={running}>
      <i />{running ? '进行中' : '下一项'}
      {near && <div className="current-remaining">
        <small>{running ? '剩余' : '距开始'}</small><time data-long={end - time > 5_999_000 || undefined}>{clockDuration(end - time)}</time>
      </div>}
    </div>
    <div className="current-range">{localTime(start)}{item.endMs !== null && ' – ' + localTime(item.endMs)}</div>
    {running && <div className="current-track" aria-hidden="true"><i style={{ transform: 'scaleX(' + progress + ')' }} /></div>}
  </>;
}
