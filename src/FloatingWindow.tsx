import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, FileText, Maximize2,
  NotebookPen, Pin, PinOff, Plus, Search, SquarePen, X,
} from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { useClock, useDayItems } from './clock';
import { WindowOptions } from './WindowOptions';
import { ClockButton, ClockPanel } from './ClockControl';
import { SearchField } from './MemoList';
import { memoTitle } from './memoUi';
import type { Memo } from './memos';
import { setResident, useResident } from './resident';
import { confirmSchedule, notePlan, previewSchedule, type ScheduleDraft, type ScheduleItem, type SchedulePreview as Preview } from './schedule';
import {
  dayLabel, firstScheduleDay, lastScheduleDay, localDay, localTime, ScheduleDialog,
  ScheduleForm, SchedulePreview, shiftDay, timeRange,
} from './ScheduleEditor';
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

function ScheduleEdit({ item, day, onClose, onSave }: {
  item?: ScheduleItem; day: string; onClose: () => void; onSave: () => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function apply(draft?: ScheduleDraft) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (draft) setPreview(await previewSchedule(draft));
      else if (preview) {
        await confirmSchedule(preview.token);
        onSave();
      }
    } catch {
      setPreview(null);
      setError('未能更新日程，请核对时间和当前版本后重试。');
    } finally {
      setBusy(false);
    }
  }
  function cancel() {
    if (preview) setPreview(null);
    else onClose();
  }
  return <ScheduleDialog title={preview ? '核对安排' : item ? '编辑日程' : '添加日程'} busy={busy} onClose={cancel}>
    {error && <p className="error-text" role="alert">{error}</p>}
    <ScheduleForm day={day} item={item} busy={busy} hidden={Boolean(preview)} onPreview={apply} onClose={cancel} />
    {preview && <SchedulePreview preview={preview} busy={busy} onConfirm={() => void apply()} onClose={cancel} />}
  </ScheduleDialog>;
}

function timelineItems(items: ScheduleItem[]) {
  return items.filter((item) => ['fixed', 'block', 'course'].includes(item.kind) && item.startMs !== null)
    .sort((a, b) => a.startMs! - b.startMs!);
}

const buckets = { action: '近期', later: '有空再做', goal: '持续目标', note: '随手记' };

function MemoGroups({ items, memos, onOpen, onChange }: {
  items: ScheduleItem[]; memos: Memo[]; onOpen: (id: string) => void; onChange: () => void;
}) {
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const matches = (title: string) => title.toLowerCase().includes(query.trim().toLowerCase());
  const notes = items.filter((item) => item.kind === 'unassigned' && (!item.id.startsWith('entry:') || !item.day));
  const ids = new Set(items.map((item) => item.sourceId));
  const other = memos.filter((memo) => !ids.has(memo.id) && matches(memoTitle(memo)));
  async function check(item: ScheduleItem, done: boolean) {
    if (!item.sourceId || saving) return;
    setSaving(true);
    setError('');
    try {
      await notePlan(item.sourceId, item.sourceRev ?? item.rev, item.goalDay, done);
      onChange();
    } catch {
      setError('未能更新完成状态，请重试。');
    } finally {
      setSaving(false);
    }
  }
  return <>
    <div className="float-heading">
      <h2>备忘</h2>
      {searching && <SearchField query={query} onQuery={setQuery} />}
      <button type="button" className="icon-button" aria-label={searching ? '关闭搜索' : '搜索备忘'} onClick={() => {
        setSearching(!searching); setQuery('');
      }}>{searching ? <X size={18} /> : <Search size={22} />}</button>
    </div>
    <div className="float-notes">
      {error && <p className="error-text" role="alert">{error}</p>}
      {!other.length && !notes.some((item) => matches(item.title)) && <p className="float-empty">{query ? '没有匹配的备忘。' : '还没有未排备忘。'}</p>}
      {(Object.keys(buckets) as (keyof typeof buckets)[]).map((bucket) => {
        const group = notes.filter((item) => (item.bucket ?? 'action') === bucket && matches(item.title));
        if (!group.length && !(bucket === 'note' && other.length)) return null;
        return <section key={bucket}>
          <h3>{buckets[bucket]}</h3>
          {group.map((item) => {
            const id = item.sourceId;
            return <div className="float-note" key={item.id} data-done={item.done}>
              {item.bucket === 'action' && item.id.startsWith('memo:') && id ?
                <input type="checkbox" aria-label={'完成 ' + item.title} checked={item.done} disabled={saving}
                  onChange={(event) => void check(item, event.currentTarget.checked)} /> : <FileText size={21} />}
              {id ? <button type="button" onClick={() => onOpen(id)}>{item.title}</button> : <span>{item.title}</span>}
            </div>;
          })}
          {bucket === 'note' && other.map((memo) => <div className="float-note" key={memo.id}>
            <FileText size={21} /><button type="button" onClick={() => onOpen(memo.id)}>{memoTitle(memo)}</button>
          </div>)}
        </section>;
      })}
    </div>
  </>;
}

export function FloatingWindow({ view, stamp, busy, error, selectedId, memos, onOpen, onMain, onHide, children }: {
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
  const [now, setNow] = useState(Date.now);
  const [chosen, setChosen] = useState('');
  const [tab, setTab] = useState<'schedule' | 'memo'>('schedule');
  const [edit, setEdit] = useState<{ id?: string; stamp: number } | null>(null);
  const wide = mode === 'wide';
  const compact = mode === 'next' || mode === 'capsule';
  const today = localDay(now);
  const day = (wide && chosen) || today;
  const schedule = useDayItems(mode === 'quick' ? '' : day, stamp);
  const { items, loading, failed } = schedule;
  const timed = timelineItems(items);
  const dated = items.filter((item) => item.kind === 'deadline' || (item.kind === 'unassigned' && item.id.startsWith('entry:') && item.day));
  const next = timed.find((item) => item.startMs! > now) ?? timed.find((item) => (item.endMs ?? 0) > now);
  const date = dayLabel(day).replace('星期', ' 周');
  const description = loading ? '正在读取…' : failed ? '无法读取日程' : '今天没有更多安排';
  const currentLine = useRef<HTMLDivElement>(null);
  const scrollDay = useRef('');

  useLayoutEffect(() => {
    if (wide && !loading && day === today && currentLine.current && scrollDay.current !== day) {
      currentLine.current.scrollIntoView?.({ block: 'center' });
      scrollDay.current = day;
    }
    if (!wide || day !== today) scrollDay.current = '';
  }, [wide, loading, day, today]);

  useEffect(() => {
    if (mode === 'quick') return;
    let timer: number;
    function update() {
      window.clearTimeout(timer);
      if (document.hidden) return;
      setNow(Date.now());
      timer = window.setTimeout(update, 60_000 - Date.now() % 60_000);
    }
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('focus', update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('focus', update);
    };
  }, [mode]);

  useEffect(() => {
    if (!wide) {
      setChosen('');
      setEdit(null);
    }
    function close() { setEdit(null); }
    window.addEventListener('blur', close);
    return () => window.removeEventListener('blur', close);
  }, [wide]);

  const clockButton = <ClockButton compact={mode === 'next'} icon={mode === 'wide' ? 'tomato' : 'timer'} clock={clock} onOpen={() => {
    setClockOpen(true);
    if (compact) resize('wide');
  }} />;
  const mark = <span aria-hidden="true" className="brand-mark" />;
  const current = day === today && <div className="float-now" ref={currentLine}><time>{localTime(now)}</time><span /></div>;
  const index = timed.findIndex((item) => item.startMs! > now);
  const editing = edit?.id ? items.find((item) => item.id === edit.id) : undefined;
  function open(id: string) { setTab('memo'); onOpen(id); }
  function eventRow(item: ScheduleItem) {
    const past = (item.endMs ?? item.startMs ?? Infinity) <= now;
    const fixed = item.kind === 'fixed' && item.sourceLabel === '手动安排' && !item.sourceId;
    const copy = <>
      <strong>{item.title}</strong>
      {item.place && <span>{item.place}</span>}
      {item.conflict && <small>时间冲突</small>}
    </>;
    return <div className="float-event" data-past={past} data-next={next === item}>
      <time>{item.startMs === null ? timeRange(item, day) : localTime(item.startMs)}</time>
      {fixed || item.sourceId ?
        <button type="button" title={timeRange(item, day)} onClick={() => {
          if (item.sourceId) open(item.sourceId);
          else setEdit({ stamp, id: item.id });
        }}>{copy}</button> : <div>{copy}</div>}
    </div>;
  }

  return <main className="quick-window" data-mode={mode} data-tab={tab}>
    {mode === 'capsule' && <header className="float-bar float-capsule" onPointerDown={drag}>
      {mark}
      <button type="button" className="float-summary" aria-label="展开下一项" onClick={() => resize('next')}>
        {next ? <><time>{localTime(next.startMs!)}</time> {next.title}</> : description}
      </button>
      {clockButton}
    </header>}
    {mode === 'next' && <>
      <header className="float-bar float-compact" onPointerDown={drag}>
        <button type="button" className="icon-button float-fold" title="收起为胶囊" aria-label="收起为胶囊" onClick={() => resize('capsule')}>{mark}</button>
        <h1>{date}</h1>
        <button type="button" className="icon-button" title="打开快记" aria-label="打开快记" onClick={() => resize('quick')}><SquarePen size={16} /></button>
        <button type="button" className="icon-button" title="展开日程和备忘" aria-label="展开日程和备忘" onClick={() => resize('wide')}><ChevronDown size={20} /></button>
      </header>
      <div className="float-next" data-empty={!next}>
        <button type="button" title={next?.title || '查看日程和备忘'} aria-label="查看日程和备忘" className="float-summary" onClick={() => resize('wide')}>
          <strong>{clock.error || (next?.title ?? description)}</strong>
          {next && <time>{timeRange(next, day)}</time>}
          {next?.place && <span>{next.place}</span>}
        </button>
        {clockButton}
      </div>
    </>}
    {!compact && <header className={wide ? 'float-bar' : 'quick-header'} onPointerDown={drag}>
      {wide ? mark : <h1 className="brand">{mark}mimo 快记</h1>}
      {wide && <nav className="float-tabs" aria-label="悬浮窗">
        <button type="button" className="scope-button" aria-current={tab === 'schedule' ? 'page' : undefined} onClick={() => setTab('schedule')}>日程</button>
        <button type="button" className="scope-button" aria-current={tab === 'memo' ? 'page' : undefined} onClick={() => setTab('memo')}>备忘</button>
      </nav>}
      <div className="workspace-actions">
        {!wide && clockButton}
        {!wide && <button type="button" className="icon-button" aria-label="展开日程和备忘" title="展开日程和备忘"
          onClick={() => resize('wide')}><Maximize2 size={16} /></button>}
        {selectedId && <button type="button" className="button subtle float-original" disabled={busy} onClick={onMain}
          title="打开原文">打开原文<ArrowUpRight size={15} /></button>}
        <WindowOptions key={mode}>
          {wide && <button type="button" className="button subtle" onClick={() => resize('quick')}><NotebookPen size={17} />打开快记</button>}
          <button type="button" className="button subtle" aria-pressed={pinned} onClick={() => {
            void setResident({ pinned: !pinned }).catch(() => view.setError('暂时无法更改固定状态。'));
          }}>{pinned ? <PinOff size={16} /> : <Pin size={16} />}{pinned ? '取消固定' : '固定悬浮窗'}</button>
          {!selectedId && <button type="button" className="button subtle" disabled={busy} onClick={onMain}>
            <ArrowUpRight size={16} />打开主窗
          </button>}
        </WindowOptions>
        <button type="button" className="icon-button float-fold" title="显示下一项" aria-label="显示下一项" onClick={() => resize('next')}><ChevronUp size={19} /></button>
        <button type="button" className="icon-button close-button" aria-label="收起快记" aria-keyshortcuts="Escape"
          title="收起快记（Esc）" disabled={busy} onClick={onHide}><X size={wide ? 22 : 19} /></button>
      </div>
    </header>}
    {(error || view.error) && <p className="quick-status error-text" role="alert">{error || view.error}</p>}
    <div className="float-body" hidden={compact}>
      {wide && <section className="float-day" aria-label="悬浮日程">
        <div className="float-heading"><h2>日程</h2>{clockButton}</div>
        <div className="float-date">
          <strong>{date}</strong>
          {day !== today && <button type="button" className="button subtle" onClick={() => setChosen('')}>今天</button>}
          <button type="button" className="icon-button" aria-label="前一天" disabled={day <= firstScheduleDay} onClick={() => setChosen(shiftDay(day, -1))}><ChevronLeft size={18} /></button>
          <button type="button" className="icon-button" aria-label="后一天" disabled={day >= lastScheduleDay} onClick={() => setChosen(shiftDay(day, 1))}><ChevronRight size={18} /></button>
        </div>
        <div className="float-timeline">
          {loading && <p className="float-empty" role="status">{description}</p>}
          {failed && <p role="alert">{description} <button className="button subtle" onClick={schedule.refresh}>重新读取</button></p>}
          {dated.map((item) => <Fragment key={item.id}>{eventRow(item)}</Fragment>)}
          {timed.map((item, i) => <Fragment key={item.id}>{i === index && current}{eventRow(item)}</Fragment>)}
          {index < 0 && current}
          {!loading && !failed && !dated.length && !timed.length && <p className="float-empty">这一天还没有安排。</p>}
        </div>
        <button className="button subtle float-add" type="button" onClick={() => setEdit({ stamp })}><Plus size={17} />添加日程</button>
      </section>}
      <section className="float-pane" aria-label="悬浮备忘">
        {wide && !selectedId && <MemoGroups items={items} memos={memos} onOpen={open} onChange={schedule.refresh} />}
        {children}
      </section>
    </div>
    {!compact && clockOpen && <ClockPanel clock={clock} stamp={stamp} onClose={() => setClockOpen(false)} />}
    {wide && edit?.stamp === stamp && (!edit.id || editing) && <ScheduleEdit item={editing} day={day} onClose={() => setEdit(null)}
      onSave={() => { setEdit(null); schedule.refresh(); }} />}
  </main>;
}
