import { TimeDigits } from './TimeDigits';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { ArrowUpRight, Check, ChevronDown, Pin, PinOff, X } from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { dueToday, eventStripe, retireSlot, useAgenda, useWidgetTaskIds } from './agenda';
import { clockDuration, useClock, useDayItems } from './clock';
import { useCompletion } from './useCompletion';
import { ClockButton, ClockPanel } from './ClockControl';
import { setResident, useResident } from './resident';
import type { ScheduleItem } from './schedule';
import { dayLabel, localDay, localTime, timeRange } from './ScheduleEditor';
import { useTeachingWeek } from './teachingWeek';
import { WindowOptions } from './WindowOptions';
import { useWidgetLayout } from './widgetLayout';
import './floating.css';

type Mode = 'capsule' | 'next' | 'wide' | 'quick';

export function useFloatMode(onChange: () => void, initialMode: 'capsule' | 'quick') {
  const [mode, setMode] = useState<Mode>(initialMode);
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

  const pendingDrag = useRef<AbortController | null>(null);
  useEffect(() => () => pendingDrag.current?.abort(), [mode]);
  function drag(event: PointerEvent<HTMLElement>) {
    pendingDrag.current?.abort();
    if (event.button !== 0 || event.isPrimary === false ||
        (event.target as Element).closest('button, input, select, details, a, textarea, label')) return;
    const { pointerId, clientX, clientY } = event;
    const session = new AbortController();
    pendingDrag.current = session;
    const { signal } = session;
    const cancel = () => session.abort();
    window.addEventListener('pointerup', cancel, { signal });
    window.addEventListener('pointercancel', cancel, { signal });
    window.addEventListener('blur', cancel, { signal });
    document.addEventListener('visibilitychange', cancel, { signal });
    window.addEventListener('pointermove', (move) => {
      if (move.pointerId !== pointerId) return;
      if (!(move.buttons & 1)) { cancel(); return; }
      if (Math.hypot(move.clientX - clientX, move.clientY - clientY) < 5) return;
      cancel();
      void invoke('float_drag').catch(() => setError('暂时无法移动窗口。'));
    }, { signal });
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
      // Align each value to the clock it represents even for fractional starts.
      const nextSecond = until % 1000 || 1000;
      const delay = details
        ? Math.min(nextSecond, 1000 - (time - item.startMs) % 1000)
        : until <= threshold ? nextSecond : Math.min(time >= item.startMs ? 10_000 : 60_000, until - threshold);
      timer = window.setTimeout(update, delay);
    };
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
  }, [item.startMs, item.endMs, minutes, details]);

  if (remaining <= 0 || (!active && !near)) return null;
  if (!active) return <time className="course-time" aria-label="距开始" aria-description={clockDuration(remaining)} title={'开始于 ' + localTime(item.startMs)}>
    <span><TimeDigits value={clockDuration(remaining)} /></span>
  </time>;
  const label = details ? '收起时间详情' : '查看已过和剩余时间';
  const leave = () => {
    window.clearTimeout(reset.current);
    if (details) reset.current = window.setTimeout(() => setDetails(false), 3000);
  };
  const closeDetails = () => {
    window.clearTimeout(reset.current);
    setDetails(false);
  };
  return <>
    {item.endMs && item.endMs > item.startMs && <div className="float-progress" aria-hidden="true"><i style={{
      transform: 'scaleX(' + Math.min(1, Math.max(0, (now - item.startMs) / (item.endMs - item.startMs))) + ')',
    }} /></div>}
    <button type="button" className="course-time" aria-label={label} aria-pressed={details} title={label}
    aria-description={'剩余 ' + clockDuration(remaining) + '，结束于 ' + localTime(item.endMs ?? item.startMs)}
    onPointerLeave={leave} onBlur={leave}
    onKeyDown={event => {
      if (!details || event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat) return;
      event.stopPropagation();
      event.preventDefault();
      closeDetails();
    }}
    onClick={() => {
      window.clearTimeout(reset.current);
      if (!details) reset.current = window.setTimeout(() => setDetails(false), 5000);
      setDetails(!details);
    }}>
    {details ? <span key="details" className="course-detail">
      <span>已过 <time><TimeDigits value={clockDuration(Math.floor((now - item.startMs) / 1000) * 1000)} /></time></span>
      <span>剩余 <time><TimeDigits value={clockDuration(remaining)} /></time></span>
    </span> : near ? <time key="end" className="course-end" aria-label="剩余"><TimeDigits value={clockDuration(remaining)} /></time>
      : <span key="active" className="course-active">进行中</span>}
    </button>
  </>;
}

function previewTasks(items: ScheduleItem[], today: string) {
  const due = items.slice(2).find((item) => dueToday(item, today));
  return [...items.slice(0, 2), ...(due ? [due] : [])];
}

function TaskList({ open, items, preview, complete, refresh, label, expanded, closing, extra = false }: {
  open: (id?: string) => void;
  items: ScheduleItem[];
  preview: ScheduleItem[];
  complete: (item: ScheduleItem) => Promise<void>;
  refresh: (item: ScheduleItem) => void;
  label: string;
  expanded: boolean;
  closing: boolean;
  extra?: boolean;
}) {
  const { pending, archive } = useCompletion(complete);
  const [error, setError] = useState('');
  if (!items.length) return null;
  const today = localDay(Date.now());
  const visible = expanded || closing ? items : preview;
  if (!visible.length) return null;
  return <section className="float-tasks" aria-label={label} data-extra={extra || undefined} inert={closing && extra}>
    {visible.map((item) =>
      <div key={item.id} className="float-note" data-saving={pending(item) || undefined} data-missed={!!item.missed} title={item.title}
        data-extra={!extra && !preview.includes(item) || undefined} inert={closing && !preview.includes(item)}>
        <input type="checkbox" aria-label={'完成并归档 ' + item.title} checked={pending(item)}
          disabled={pending(item)} onChange={(event) => {
            setError('');
            void archive(item, event.currentTarget.closest('.float-note'), () => { refresh(item); retireSlot(item); },
              () => setError('未能归档，请刷新后重试。'));
          }} />
        {pending(item) && <Check className="float-check" size={12} aria-hidden="true" />}
        <button type="button" className="float-read" disabled={pending(item)}
          aria-description="在主窗查看" onClick={() => open(item.sourceId ?? undefined)}>
          <span>{item.title}</span>
        </button>
        {dueToday(item, today) && <small>{localTime(item.dueMs!)} 截止</small>}
      </div>)}
    {error && <p role="alert" className="error-text">{error}</p>}
  </section>;
}

function DailyWidget({ view, stamp, onMain, clock, openClock, error }: {
  view: ReturnType<typeof useFloatMode>;
  stamp: number;
  onMain: (id?: string) => void;
  clock: ReturnType<typeof useClock>;
  openClock: () => void;
  error: string;
}) {
  const { mode, resize, drag, setError } = view;
  const foldButton = useRef<HTMLButtonElement>(null);
  const homeButton = useRef<HTMLButtonElement>(null);
  const expanded = mode === 'next';
  const { countdownMinutes, riseMinutes, reduced } = useResident();
  const [now, setNow] = useState(Date.now);
  // A native wake notification can arrive before the next minute tick or focus event.
  const day = localDay();
  const week = useTeachingWeek(day);
  const taskIds = useWidgetTaskIds();
  const { items, loading, failed, refresh, remove } = useDayItems(day, stamp, taskIds);
  function archived(item: ScheduleItem) {
    remove(item);
    refresh();
  }
  const { before, loose, complete } = useAgenda(items, day, now);
  const events = timeline(items, now);
  const [current, next] = events;
  const courseStart = events.find((item) => (item.kind === 'course' || item.kind === 'fixed')
    && item.startMs > now)?.startMs ?? null;
  const lead = Math.max(countdownMinutes, riseMinutes) * 60_000;
  const showNext = next && next.startMs - now <= lead;
  const previewCount = showNext ? 2 : 1;
  const { content, closing } = useWidgetLayout(mode, loading, courseStart, reduced, setError);
  const visible = expanded || closing ? events : events.slice(0, previewCount);
  const gapTasks = (id: string | null) => before(id).filter((item) => !item.missed && !item.done);
  // Spend the folded rows in reading order. Gaps belong to their following event.
  const groups = events.map(item => gapTasks(item.id));
  groups.push(gapTasks(null));
  let slots = showNext ? 1 : 2;
  const preview = new Set<ScheduleItem>();
  for (const group of [...groups.slice(0, previewCount + (previewCount >= events.length ? 1 : 0)), loose]) {
    if (slots <= 0) break;
    const take = !current && slots === 2 ? previewTasks(group, day) : group.slice(0, slots);
    take.forEach(item => preview.add(item));
    slots -= take.length;
  }
  const hidden = [...groups.flat(), ...loose].filter(item => !preview.has(item));
  const hiddenCount = Math.max(0, events.length - previewCount) + hidden.length;
  const inPreview = (item: ScheduleItem) => preview.has(item);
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
    window.addEventListener('pageshow', update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('focus', update);
      window.removeEventListener('pageshow', update);
    };
  }, [boundary, stamp]);

  function gap(id: string | null, extra: boolean) {
    const tasks = gapTasks(id);
    return <TaskList open={onMain} key={'gap:' + (id ?? 'tail')} items={tasks} preview={tasks.filter(inPreview)}
      label="间隔待办" complete={complete} refresh={archived} expanded={expanded} closing={closing} extra={extra} />;
  }
  // A single event can need more room even when there are no hidden rows.
  // Keep the expansion affordance while open and remeasure the compact text
  // when the font, content, available width or countdown changes.
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    if (expanded || closing) return;
    const lines = Array.from(content.current?.querySelectorAll<HTMLElement>(
      '.float-summary strong, .float-summary span, .float-read span',
    ) ?? []);
    if (!lines.length) { setClipped(false); return; }
    const measure = () => {
      setClipped(lines.some(line =>
        line.scrollWidth > line.clientWidth + 1 || line.scrollHeight > line.clientHeight + 1));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    for (const line of lines) observer.observe(line);
    return () => observer.disconnect();
  }, [content, expanded, closing, items, day, now, hiddenCount, showNext]);

  const fold = expanded ? '收起日程' : '展开日程';
  const hiddenDue = hidden.filter(item => dueToday(item, day)).length;
  const foldHint = expanded ? fold : !hiddenCount ? '展开查看完整安排' : '另有 ' + hiddenCount + ' 项' + (hiddenDue ? '，其中 ' + hiddenDue + ' 项今天截止' : '');
  const focus = clock.state?.focus;
  const focusStatus = focus?.finished ? '本轮已结束' : focus?.running ? '专注中' : '已暂停';
  const clockButton = <ClockButton compact={!!focus} icon="tomato" clock={clock} onOpen={openClock} />;
  function collapse() {
    // The last check can remove the disclosure itself. Never strand focus in a hidden row.
    const destination = hiddenCount || clipped ? foldButton : homeButton;
    destination.current?.focus({ preventScroll: true });
    resize('capsule');
  }
  return <div className="float-scroll" onScroll={({ currentTarget }) => {
    currentTarget.toggleAttribute('data-scrolled', currentTarget.scrollTop > 1);
  }} onKeyDown={(event) => {
    if (event.key !== 'Escape' || !expanded || event.defaultPrevented || event.repeat
      || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopPropagation();
    collapse();
  }}>
    <div className="float-content" ref={content} data-closing={closing || undefined}
      data-expanded={expanded || closing || undefined}>
      <header className="float-bar" onPointerDown={drag} onDoubleClick={event => {
        if (event.button || (event.target as Element).closest('button') || (!expanded && !hiddenCount && !clipped)) return;
        if (expanded) collapse();
        else resize('next');
      }}>
        <button type="button" className="icon-button float-home" ref={homeButton} onClick={() => onMain()} aria-label="打开主窗" title="打开主窗">
          <span aria-hidden="true" className="brand-mark" />
        </button>
        <h1>{dayLabel(day).replace('星期', ' 周')}{week !== null && <span>第{week}周</span>}</h1>
        {!focus && clockButton}
        {(expanded || hiddenCount > 0 || clipped) && <button type="button" className="icon-button float-fold" ref={foldButton}
          title={expanded ? '收起日程（Esc）' : foldHint} data-due={!!hiddenDue && !expanded || undefined} aria-label={fold} aria-description={expanded ? undefined : foldHint}
          aria-expanded={expanded} aria-keyshortcuts={expanded ? 'Escape' : undefined} onClick={() => expanded ? collapse() : resize('next')}>
          <span aria-hidden="true">{expanded || !hiddenCount ? '' : '另有' + (hiddenCount > 99 ? '99+' : hiddenCount) + '项'}</span>
          <ChevronDown size={17} />
        </button>}
      </header>
      {focus && <div className="float-focus" role="group" aria-label="番茄专注" data-running={focus.running || undefined}>
        <button type="button" onClick={openClock} title="专注详情" aria-label="专注详情"
          aria-description={[focusStatus, focus.title].filter(Boolean).join('，')} aria-haspopup="dialog">
          <svg className="focus-trace" aria-hidden="true" viewBox="0 0 20 20">
            <circle cx="10" cy="10" r="8" />
            <circle cx="10" cy="10" r="8" pathLength="1" strokeDasharray="1" strokeDashoffset={1 - clock.progress} />
          </svg>
          <span>{focusStatus}</span>
          {focus.title && <strong>{focus.title}</strong>}
        </button>
        {clockButton}
      </div>}
      {(error || clock.error) && <p role="alert" className="error-text">{error || clock.error}</p>}
      {!current && (failed || loading || (!loose.length && !gapTasks(null).length && !focus)) && (failed ?
        <button type="button" className="float-empty" onClick={refresh}>日程读取失败，点击重试</button> :
        <button type="button" className="float-empty" onClick={() => onMain()} title="打开主窗" aria-description="打开主窗">
          {loading ? '正在读取…' : '今天没有更多安排'}
        </button>)}
      {visible.map((item, index) => <Fragment key={item.id}>
        {gap(item.id, index >= previewCount)}
        <div className={index ? 'float-follow' : 'float-next'} data-stripe={eventStripe(item.title)}
          data-running={index === 0 && item.startMs <= now || undefined}
          data-extra={index >= previewCount || undefined} inert={closing && index >= previewCount}>
          <button type="button" className="float-summary" onClick={() => onMain()}
            aria-description="打开主窗" title={[item.title, item.place, timeRange(item, day), '打开主窗'].filter(Boolean).join(' · ')}>
            <strong>{item.title}</strong>
            {!index && <time>{timeRange(item, day)}</time>}
            {item.place && <span>{item.place}</span>}
            {!!index && <time>{expanded || closing ? timeRange(item, day) : localTime(item.startMs)}</time>}
          </button>
          {!index && <CourseTime key={item.startMs} item={item} minutes={countdownMinutes} />}
        </div>
      </Fragment>)}
      {!loading && visible.length === events.length && gap(null, previewCount < events.length)}
      <TaskList open={onMain} items={loose} preview={loose.filter(inPreview)} label="未安排待办" complete={complete} refresh={archived} expanded={expanded} closing={closing} />
    </div>
  </div>;
}

export function FloatingWindow({ view, stamp, busy, error, selectedId, onMain, onHide, children }: {
  view: ReturnType<typeof useFloatMode>;
  stamp: number;
  busy: boolean;
  error: string;
  selectedId: string | null;
  onMain: (id?: string) => void;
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
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.float-content .clock-button, .quick-header .clock-button')?.focus({ preventScroll: true }));
  }
  return <main className="quick-window" data-mode={mode}>
    {!quick && <DailyWidget view={view} stamp={stamp} onMain={onMain} clock={clock}
      openClock={openClock} error={error || view.error} />}
    {quick && <header className="quick-header" onPointerDown={drag}>
      <h1 className="brand"><span aria-hidden="true" className="brand-mark" />mimo 快记</h1>
      <div className="workspace-actions">
        <ClockButton icon="tomato" clock={clock} onOpen={openClock} />
        {selectedId && <button type="button" className="button subtle float-original" disabled={busy} onClick={() => onMain()}
          title="打开原文">打开原文<ArrowUpRight size={15} /></button>}
        <WindowOptions>
          <button type="button" className="button subtle" aria-pressed={pinned} onClick={() => {
            void setResident({ pinned: !pinned }).catch(() => view.setError('暂时无法更改固定状态。'));
          }}>{pinned ? <PinOff size={16} /> : <Pin size={16} />}{pinned ? '取消固定' : '固定悬浮窗'}</button>
          {!selectedId && <button type="button" className="button subtle" disabled={busy} onClick={() => onMain()}>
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
