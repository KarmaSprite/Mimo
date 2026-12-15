import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { ArrowUpRight, ChevronDown, Pin, PinOff, X } from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { dueToday, eventStripe, useAgenda } from './agenda';
import { clockDuration, useClock, useDayItems } from './clock';
import { ClockButton, ClockPanel } from './ClockControl';
import type { Memo } from './memos';
import { setResident, useResident } from './resident';
import type { ScheduleItem } from './schedule';
import { dayLabel, localDay, timeRange } from './ScheduleEditor';
import { useTeachingWeek } from './teachingWeek';
import { WindowOptions } from './WindowOptions';
import './floating.css';

type Mode = 'capsule' | 'next' | 'wide' | 'quick';

export function useFloatMode(onChange: () => void) {
  const [mode, setMode] = useState<Mode>('quick');
  const [error, setError] = useState('');
  const [clockOpen, setClockOpen] = useState(false);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const subscription = listen<Mode>('float-mode', ({ payload }) => {
      if (disposed) return;
      onChange();
      setMode(payload);
      setError('');
      if (payload !== 'wide') setClockOpen(false);
    }, { target: 'quick' });
    void subscription.catch(() => { if (!disposed) setError('暂时无法同步窗口。'); });
    return () => {
      disposed = true;
      void subscription.then((stop) => stop()).catch(() => undefined);
    };
  }, [onChange]);

  function resize(mode: Mode) {
    setError('');
    void invoke('float_mode', { mode }).catch(() => {
      setClockOpen(false);
      setError('暂时无法切换窗口。');
    });
  }

  function drag(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0 || (event.target as Element).closest('button, input, select, details')) return;
    void invoke('float_drag').catch(() => setError('暂时无法移动窗口。'));
  }

  return { mode, resize, error, setError, clockOpen, setClockOpen, drag };
}


type TimedItem = ScheduleItem & { startMs: number };

function timeline(items: ScheduleItem[], now: number) {
  return items.filter((item): item is TimedItem =>
    !item.done && ['fixed', 'block', 'course'].includes(item.kind)
    && item.startMs !== null && (item.endMs ?? item.startMs) > now)
    .sort((a, b) => a.startMs - b.startMs);
}

function CourseTime({ item, minutes }: { item: TimedItem; minutes: number }) {
  const [details, setDetails] = useState(false);
  const [now, setNow] = useState(Date.now);
  const reset = useRef<number>(undefined);
  const active = item.startMs <= now;
  const remaining = (active ? item.endMs ?? item.startMs : item.startMs) - now;
  const near = remaining > 0 && remaining <= minutes * 60_000;

  useEffect(() => () => window.clearTimeout(reset.current), []);
  useEffect(() => {
    let timer: number;
    const update = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const time = Date.now();
      setNow(time);
      const end = time < item.startMs ? item.startMs : item.endMs;
      if (!end || end <= time) return;
      const until = end - time;
      const threshold = minutes * 60_000;
      const delay = details || until <= threshold ? (until % 1000 || 1000) : until - threshold;
      timer = window.setTimeout(update, delay);
    };
    update();
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [item.startMs, item.endMs, minutes, details]);

  if (remaining <= 0 || (!active && !near)) return null;
  if (!active) return <time className="course-time" aria-label="距开始">{clockDuration(remaining)}</time>;
  const label = details ? '收起时间详情' : '查看已过和剩余时间';
  const leave = () => {
    window.clearTimeout(reset.current);
    if (details) reset.current = window.setTimeout(() => setDetails(false), 3000);
  };
  return <button type="button" className="course-time" aria-label={label} aria-pressed={details} title={label}
    onPointerEnter={() => window.clearTimeout(reset.current)} onPointerLeave={leave} onBlur={leave}
    onClick={() => { window.clearTimeout(reset.current); setDetails(!details); }}>
    {details ? <span key="details" className="course-detail">
      <span>已过 <time>{clockDuration(Math.floor((now - item.startMs) / 1000) * 1000)}</time></span>
      <span>剩余 <time>{clockDuration(remaining)}</time></span>
    </span> : near ? <time key="end" aria-label="距结束">{clockDuration(remaining)}</time>
      : <span key="active" className="course-active">进行中</span>}
  </button>;
}

function TaskList({ items, complete, label, limit }: {
  items: ScheduleItem[];
  complete: (item: ScheduleItem) => Promise<void>;
  label: string;
  limit: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  async function archive(item: ScheduleItem) {
    if (pending) return;
    setPending(item.id);
    setError('');
    try { await complete(item); }
    catch { setError('未能归档，请刷新后重试。'); }
    finally { setPending(''); }
  }
  if (!items.length) return null;
  const today = localDay(Date.now());
  const extra = items.slice(limit).find((item) => dueToday(item, today));
  const visible = expanded ? items : [...items.slice(0, limit), ...(extra ? [extra] : [])];
  const hiddenCount = items.length - Math.min(items.length, limit) - Number(!!extra);
  return <section className="float-tasks" aria-label={label}>
    {visible.map((item) =>
      <label key={item.id} className="float-note" data-missed={!!item.missed} title={item.title}>
        <input type="checkbox" aria-label={'完成并归档 ' + item.title} checked={pending === item.id}
          disabled={!!pending} onChange={() => void archive(item)} />
        <span>{item.title}</span>
        {dueToday(item, today) && <small>{new Date(item.dueMs!).toTimeString().slice(0, 5)} 截止</small>}
      </label>)}
    {hiddenCount > 0 && <button type="button" className="float-more" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '另有 ' + hiddenCount + ' 项'}
      <ChevronDown size={14} /></button>}
    {error && <p role="alert" className="error-text">{error}</p>}
  </section>;
}

function DailyWidget({ view, stamp, onMain, clock, openClock, error }: {
  view: ReturnType<typeof useFloatMode>;
  stamp: number;
  onMain: () => void;
  clock: ReturnType<typeof useClock>;
  openClock: () => void;
  error: string;
}) {
  const { mode, resize, drag, setError } = view;
  const expanded = mode === 'next';
  const { countdownMinutes, riseMinutes } = useResident();
  const [now, setNow] = useState(Date.now);
  const day = localDay(now);
  const week = useTeachingWeek(day);
  const { items, loading, failed, refresh } = useDayItems(day, stamp);
  const { before, loose, complete } = useAgenda(items, day, now);
  const events = timeline(items, now);
  const [current, next] = events;
  const courseStart = events.find((item) => (item.kind === 'course' || item.kind === 'fixed')
    && item.startMs > now)?.startMs ?? null;
  const lead = Math.max(countdownMinutes, riseMinutes) * 60_000;
  const showNext = next && next.startMs - now <= lead;
  const visible = expanded ? events : events.slice(0, showNext ? 2 : 1);
  const content = useRef<HTMLDivElement>(null);
  const boundary = Math.min(...[current?.startMs, current?.endMs, next?.startMs,
    next && next.startMs - lead, courseStart].filter((time): time is number => time != null && time > now));

  useEffect(() => {
    let timer: number;
    function update() {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const time = Date.now();
      setNow(time);
      const minute = 60_000 - time % 60_000;
      timer = window.setTimeout(update, boundary > time ? Math.min(minute, boundary - time) : minute);
    }
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('focus', update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('focus', update);
    };
  }, [boundary]);

  useLayoutEffect(() => {
    const node = content.current;
    if (!node || !isTauri() || mode === 'wide' || loading) return;
    let last = 0;
    const sync = () => {
      const height = Math.ceil(node.getBoundingClientRect().height);
      if (!height || last === height) return;
      last = height;
      void invoke('float_layout', { height: Math.min(height, 500), courseStart })
        .catch(() => setError('暂时无法调整悬浮窗。'));
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => observer.disconnect();
  }, [mode, courseStart, loading, setError]);

  async function archive(item: ScheduleItem) {
    await complete(item);
    refresh();
  }
  function gap(id: string | null) {
    return <TaskList key={'gap:' + (id ?? 'tail')} items={before(id).filter((item) => !item.missed && !item.done)}
      label="间隔待办" complete={archive} limit={expanded ? Infinity : 2} />;
  }
  const fold = expanded ? '收起日程' : '展开日程';
  const focus = clock.state?.focus;
  const clockButton = <ClockButton compact={expanded} icon="tomato" clock={clock} onOpen={openClock} />;
  return <div className="float-scroll">
    <div className="float-content" ref={content}>
      <header className="float-bar" onPointerDown={drag}>
        <button type="button" className="icon-button float-home" onClick={onMain} aria-label="打开主窗" title="打开主窗">
          <span aria-hidden="true" className="brand-mark" />
        </button>
        <h1>{dayLabel(day).replace('星期', ' 周')}{week !== null && <span>第{week}周</span>}</h1>
        {!focus && clockButton}
        <button type="button" className="icon-button float-fold" title={fold} aria-label={fold}
          aria-expanded={expanded} onClick={() => resize(expanded ? 'capsule' : 'next')}><ChevronDown size={18} /></button>
      </header>
      {focus && <div className="float-focus" aria-label="番茄专注">
        <button type="button" onClick={openClock} title="专注详情">
          <span>{focus.finished ? '本轮已结束' : focus.running ? '专注中' : '已暂停'}</span>
          {focus.title && <strong>{focus.title}</strong>}
        </button>
        {clockButton}
      </div>}
      {error && <p role="alert" className="error-text">{error}</p>}
      {!current && (failed || loading || (!loose.length && !before(null).length && !focus)) && (failed ?
        <button type="button" className="float-empty" onClick={refresh}>日程读取失败，点击重试</button> :
        <button type="button" className="float-empty" onClick={onMain}>
          {loading ? '正在读取…' : '今天没有更多安排'}
        </button>)}
      {visible.map((item, index) => <Fragment key={item.id}>
        {gap(item.id)}
        <div key={index ? 'following' : 'current'} className={index ? 'float-follow' : 'float-next'} data-stripe={eventStripe(item.title)}>
          <button type="button" className="float-summary" onClick={onMain}
            title={[item.title, item.place, timeRange(item, day)].filter(Boolean).join(' · ')}>
            <strong>{item.title}</strong>
            {item.place && <span>{item.place}</span>}
            <time>{timeRange(item, day)}</time>
          </button>
          {!index && <CourseTime item={item} minutes={countdownMinutes} />}
        </div>
      </Fragment>)}
      {!loading && visible.length === events.length && gap(null)}
      <TaskList items={loose} label="未安排待办" complete={archive} limit={expanded ? Infinity : 2} />
    </div>
  </div>;
}

export function FloatingWindow({ view, stamp, busy, error, selectedId, onMain, onHide, children }: {
  view: ReturnType<typeof useFloatMode>;
  stamp: number;
  busy: boolean;
  error: string;
  selectedId: string | null;
  memos: Memo[];
  onOpen: (id: string) => void;
  onMain: () => void;
  onHide: () => void;
  children: ReactNode;
}) {
  const { mode, resize, clockOpen, setClockOpen, drag } = view;
  const { pinned } = useResident();
  const clock = useClock(stamp);
  const previous = useRef<'capsule' | 'next'>('capsule');
  const quick = mode === 'quick';
  function openClock() {
    if (mode === 'capsule' || mode === 'next') {
      previous.current = mode;
      resize('wide');
    }
    setClockOpen(true);
  }
  function closeClock() {
    setClockOpen(false);
    if (mode === 'wide') resize(previous.current);
  }
  return <main className="quick-window" data-mode={mode}>
    {!quick && <DailyWidget view={view} stamp={stamp} onMain={onMain} clock={clock}
      openClock={openClock} error={error || view.error} />}
    {quick && <header className="quick-header" onPointerDown={drag}>
      <h1 className="brand"><span aria-hidden="true" className="brand-mark" />mimo 快记</h1>
      <div className="workspace-actions">
        <ClockButton icon="tomato" clock={clock} onOpen={openClock} />
        {selectedId && <button type="button" className="button subtle float-original" disabled={busy} onClick={onMain}
          title="打开原文">打开原文<ArrowUpRight size={15} /></button>}
        <WindowOptions>
          <button type="button" className="button subtle" aria-pressed={pinned} onClick={() => {
            void setResident({ pinned: !pinned }).catch(() => view.setError('暂时无法更改固定状态。'));
          }}>{pinned ? <PinOff size={16} /> : <Pin size={16} />}{pinned ? '取消固定' : '固定悬浮窗'}</button>
          {!selectedId && <button type="button" className="button subtle" disabled={busy} onClick={onMain}>
            <ArrowUpRight size={16} />打开主窗
          </button>}
        </WindowOptions>
        <button type="button" className="icon-button close-button" aria-label="收起快记" aria-keyshortcuts="Escape"
          title="收起快记（Esc）" disabled={busy} onClick={onHide}><X size={19} /></button>
      </div>
    </header>}
    {quick && (error || view.error) && <p className="quick-status error-text" role="alert">{error || view.error}</p>}
    <div className="float-body" hidden={!quick}>{children}</div>
    {(mode === 'wide' || quick) && clockOpen && <ClockPanel clock={clock} stamp={stamp} onClose={closeClock} />}
  </main>;
}
