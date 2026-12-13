import {
  AlertTriangle, ArrowDown, ArrowUp, Bell, CalendarDays, ChevronLeft, ChevronRight, Clock3,
  Flag, GripVertical, Link2, MapPin, NotebookPen, Plus, RotateCcw, Undo2,
} from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import {
  confirmSchedule, listSchedule, notePlan, previewSchedule, reorderSchedule, undoSchedule,
  type ScheduleDraft, type ScheduleItem, type SchedulePreview as PreviewData, type ScheduleView as ScheduleData,
} from './schedule';
import {
  dayLabel, GoalDateForm, lastScheduleDay, firstScheduleDay, localDay, localTime, ScheduleDialog, ScheduleForm, SchedulePreview, shiftDay, timeRange,
} from './ScheduleEditor';

interface ScheduleViewProps {
  onSource: (id: string) => void;
  onCompose: () => void;
  refreshStamp: number;
}

type Panel =
  | { kind: 'form'; item?: ScheduleItem }
  | { kind: 'goal'; item: ScheduleItem }
  | { kind: 'preview'; data: PreviewData };
type DayResult = { key: string; data: ScheduleData | null };
type Undo = { id: string; day: string };

const position = { day: '', scrollTop: 0 };
const bucketLabels = { action: '近期行动', later: '有空再做', goal: '持续目标', note: '普通备忘' };

function editableMemo(item: ScheduleItem) {
  return item.kind === 'unassigned' && item.id.startsWith('memo:') && !!item.sourceId;
}

function ItemDetails({ item, onSource }: { item: ScheduleItem; onSource: (id: string) => void }) {
  const { sourceId } = item;
  return (
    <>
      <div className="schedule-item-meta">
        {item.place && <span><MapPin size={14} />{item.place}</span>}
        {item.reminderMin !== null && <span><Bell size={13} />提前 {item.reminderMin} 分钟提醒</span>}
      </div>
      {(item.evidence || sourceId) && <div className="schedule-item-source">
        {item.evidence && <details className="schedule-evidence">
          <summary><Link2 size={13} />回查原文</summary>
          <blockquote>{item.evidence}</blockquote>
        </details>}
        {sourceId && <button type="button" className="button subtle schedule-source-button" onClick={() => onSource(sourceId)}>打开原文</button>}
      </div>}
    </>
  );
}

function EventCard({ item, items, onSource, past }: {
  item: ScheduleItem;
  items: ScheduleItem[];
  onSource: (id: string) => void;
  past?: boolean;
}) {
  return (
    <article className={'schedule-event' + (item.conflict ? ' is-conflict' : '') + (past ? ' is-past' : '')}>
      <div className="schedule-item-heading">
        <h3>{item.title}</h3>
        {item.conflict && <span className="schedule-conflict"><AlertTriangle size={14} />时间冲突</span>}
      </div>
      <ItemDetails item={item} onSource={onSource} />
      {item.conflictWith.length > 0 && <p className="schedule-conflict-detail">
        与 {item.conflictWith.map((name) => {
          const other = items.find((entry) => entry.id !== item.id && (entry.id === name || entry.title === name));
          return other ? other.title + (other.place ? '（' + other.place + '）' : '') : name;
        }).join('、')} 重叠
      </p>}
    </article>
  );
}

function errorText(reason: unknown, fallback: string) {
  if (reason === 'stale_revision') return '此项已有后续修改。请按最新日程重新操作。';
  if (reason === 'private') return '原文已被遮挡。请打开备忘查看可用的操作。';
  if (reason === 'invalid_input') return '请检查时间、标题与提醒分钟数。';
  if (reason === 'duplicate') return '这项安排已存在。';
  return fallback;
}

export function ScheduleView({ onSource, onCompose, refreshStamp }: ScheduleViewProps) {
  const [day, setDay] = useState(() => position.day || localDay());
  const [now, setNow] = useState(Date.now);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [generation, setGeneration] = useState(0);
  const [result, setResult] = useState<DayResult | null>(null);
  const [activePanel, setActivePanel] = useState<{ key: string; panel: Panel } | null>(null);
  const [standalone, setStandalone] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [dragTarget, setDragTarget] = useState<{ key: string; id: string; after: boolean } | null>(null);
  const drag = useRef<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const nowMarker = useRef<HTMLLIElement>(null);
  const present = useRef(false);
  const operation = useRef(false);
  const currentKey = useRef('');
  const restoreOrderFocus = useRef('');
  const pendingScroll = useRef(position.scrollTop);
  const key = day + '/' + refreshStamp + '/' + generation;
  const loaded = visible && result?.key === key;
  const view = loaded ? result.data : null;
  const freshPanel = visible && activePanel?.key === key ? activePanel.panel : null;
  const panel: Panel | null = freshPanel ?? (standalone ? { kind: 'form' } : null);
  const today = localDay(now);
  const isToday = day === today;

  useLayoutEffect(() => {
    present.current = true;
    return () => { present.current = false; };
  }, []);

  useLayoutEffect(() => {
    currentKey.current = visible ? key : '';
    return () => {
      currentKey.current = '';
      drag.current = null;
    };
  }, [key, visible]);

  useEffect(() => {
    function hide() {
      currentKey.current = '';
      drag.current = null;
      setVisible(false);
      setActivePanel(null);
      setResult(null);
      setDragTarget(null);
    }
    function show() {
      setNow(Date.now());
      setGeneration((value) => value + 1);
      setVisible(true);
    }
    function visibilityChanged() {
      if (document.hidden) hide();
      else show();
    }
    const tick = window.setInterval(() => setNow(Date.now()), 15_000);
    window.addEventListener('blur', hide);
    window.addEventListener('focus', show);
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener('blur', hide);
      window.removeEventListener('focus', show);
      document.removeEventListener('visibilitychange', visibilityChanged);
    };
  }, []);

  useEffect(() => {
    if (!visible) return;
    function commit(data: ScheduleData | null) {
      if (currentKey.current === key) setResult({ key, data });
    }
    void listSchedule(day).then(commit, () => commit(null));
  }, [day, key, visible]);

  useLayoutEffect(() => {
    if (!view) return;
    if (scroller.current) scroller.current.scrollTop = pendingScroll.current;
    if (restoreOrderFocus.current) {
      const row = [...(scroller.current?.querySelectorAll<HTMLElement>('[data-memo-id]') ?? [])]
        .find((element) => element.dataset.memoId === restoreOrderFocus.current);
      row?.focus({ preventScroll: true });
      restoreOrderFocus.current = '';
    }
  }, [view]);

  function pickDay(next: string) {
    if (next === day || next < firstScheduleDay || next > lastScheduleDay) return;
    refresh();
    position.day = next;
    position.scrollTop = 0;
    pendingScroll.current = 0;
    setDay(next);
  }

  function refresh() {
    currentKey.current = '';
    setGeneration((value) => value + 1);
  }

  function openPanel(next: Panel) {
    setMessage(null);
    if (next.kind === 'form' && !next.item) {
      setStandalone(true);
      setActivePanel(null);
    } else {
      setActivePanel({ key, panel: next });
    }
  }

  function closePanel() {
    setStandalone(false);
    setActivePanel(null);
    setMessage(null);
  }

  async function run(task: () => Promise<void>, fallback: string) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setMessage(null);
    try {
      await task();
    } catch (reason) {
      if (present.current) {
        if (reason === 'private' || reason === 'stale_revision') {
          setActivePanel(null);
          if (reason === 'stale_revision') refresh();
        }
        setMessage({ text: errorText(reason, fallback), error: true });
      }
    } finally {
      operation.current = false;
      if (present.current) setBusy(false);
    }
  }

  function requestPreview(input: ScheduleDraft) {
    void run(async () => {
      const data = await previewSchedule(input);
      if (currentKey.current === key) openPanel({ kind: 'preview', data });
    }, '暂时无法生成预览，请重试。');
  }

  function confirm(data: PreviewData) {
    void run(async () => {
      const receipt = await confirmSchedule(data.token);
      if (!present.current) return;
      setActivePanel(null);
      setStandalone(false);
      if (receipt.undoId) setUndo({ id: receipt.undoId, day });
      setMessage({ text: receipt.duplicate ? '安排已存在。' : '已保存固定安排。' });
      if (day === data.after.day) refresh();
      else pickDay(data.after.day);
    }, '安排未保存，请重新预览后重试。');
  }

  function revert(change: Undo) {
    void run(async () => {
      await undoSchedule(change.id);
      if (!present.current) return;
      setUndo(null);
      setMessage({ text: '已撤销安排。' });
      if (day === change.day) refresh();
      else pickDay(change.day);
    }, '暂时无法撤销这项安排。');
  }

  const items = view?.items ?? [];
  const fixed = items.filter((item) => item.kind === 'fixed').sort((a, b) => (a.startMs ?? Infinity) - (b.startMs ?? Infinity));
  const dated = items.filter((item) => item.kind === 'deadline' || (item.kind === 'unassigned' && item.id.startsWith('entry:') && item.day !== ''));
  const memos = items.filter((item) => item.kind === 'unassigned' && (!item.id.startsWith('entry:') || item.day === ''));
  const orderedIds = memos.filter(editableMemo).map((item) => item.id);
  const nextIndex = fixed.findIndex((item) => item.startMs !== null && item.startMs > now);
  const upcoming = isToday && nextIndex >= 0 ? fixed[nextIndex] : null;
  const ongoing = isToday ? fixed.find((item) => item.startMs !== null && item.endMs !== null && item.startMs <= now && item.endMs > now) : null;

  function applyOrder(ids: string[], focus = '') {
    void run(async () => {
      await reorderSchedule(day, ids);
      if (!present.current) return;
      restoreOrderFocus.current = focus;
      setMessage({ text: ids.length ? '已保存备忘顺序。' : '已恢复自动排序。' });
      refresh();
    }, '备忘顺序未保存。');
  }

  function moveBy(id: string, offset: number) {
    const index = orderedIds.indexOf(id);
    const nextIndex = index + offset;
    if (index < 0 || nextIndex < 0 || nextIndex >= orderedIds.length) return;
    const next = [...orderedIds];
    [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
    applyOrder(next, id);
  }

  function hoverDrop(event: DragEvent<HTMLElement>, id: string) {
    if (!drag.current || drag.current === id || busy) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const after = event.clientY >= rect.top + rect.height / 2;
    setDragTarget((value) => value?.key === key && value.id === id && value.after === after ? value : { key, id, after });
  }

  function endDrag() {
    drag.current = null;
    setDragTarget(null);
  }

  function drop(event: DragEvent<HTMLElement>, target: string) {
    event.preventDefault();
    const from = drag.current;
    const rect = event.currentTarget.getBoundingClientRect();
    const after = event.clientY >= rect.top + rect.height / 2;
    endDrag();
    if (!from || from === target || !orderedIds.includes(from)) return;
    const next = orderedIds.filter((id) => id !== from);
    const index = next.indexOf(target);
    if (index < 0) return;
    next.splice(index + (after ? 1 : 0), 0, from);
    if (next.some((id, index) => id !== orderedIds[index])) applyOrder(next, from);
  }

  function savePlan(item: ScheduleItem, goalDay: string | null, done: boolean) {
    if (!item.sourceId) return;
    const id = item.sourceId;
    void run(async () => {
      await notePlan(id, item.sourceRev ?? item.rev, goalDay, done);
      if (!present.current) return;
      setActivePanel(null);
      restoreOrderFocus.current = item.id;
      refresh();
    }, '备忘安排未保存。');
  }

  function wrapNow() {
    return (
      <li className="schedule-now" ref={nowMarker} tabIndex={-1}>
        <time dateTime={localTime(now)}>{localTime(now)}</time><span>现在</span>
      </li>
    );
  }

  function memoCard(item: ScheduleItem) {
    const editable = editableMemo(item);
    const index = orderedIds.indexOf(item.id);
    const goalExpired = item.goalDay !== null && item.goalDay < today;
    const reorderable = editable && orderedIds.length > 1;
    const positionClass = dragTarget?.key === key && dragTarget.id === item.id ? (dragTarget.after ? ' has-drop-after' : ' has-drop-before') : '';
    return (
      <li key={item.id} data-memo-id={item.id} tabIndex={-1} className={'schedule-memo' + positionClass}
        onDragOver={reorderable ? (event) => hoverDrop(event, item.id) : undefined}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
            setDragTarget((value) => value?.id === item.id ? null : value);
          }
        }}
        onDrop={reorderable ? (event) => drop(event, item.id) : undefined}>
        <div className="schedule-memo-main">
          {reorderable && <span className="schedule-drag" title="拖动调整顺序" draggable={!busy} aria-hidden="true"
            onDragStart={(event) => {
              drag.current = item.id;
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('text/plain', '备忘排序');
            }} onDragEnd={endDrag}><GripVertical size={17} /></span>}
          <div className="schedule-memo-copy">
            <div className="schedule-item-heading">
              {editable && item.bucket === 'action' ? (
                <label className={'schedule-action-check' + (item.done ? ' is-done' : '')}>
                  <input type="checkbox" checked={item.done} disabled={busy} onChange={(event) => savePlan(item, item.goalDay, event.target.checked)} />
                  <span>{item.title}</span>
                </label>
              ) : <h3>{item.title}</h3>}
              {item.bucket && <span className="schedule-bucket">{goalExpired ? '待回顾' : bucketLabels[item.bucket]}</span>}
            </div>
            {item.reason && <p className="schedule-memo-reason">{item.reason}</p>}
            {item.goalDay && <p className="schedule-memo-reason">考试日期 <time dateTime={item.goalDay}>{dayLabel(item.goalDay)}</time></p>}
            <ItemDetails item={item} onSource={onSource} />
          </div>
          {reorderable && <div className="schedule-reorder">
            <button type="button" className="icon-button" title="上移备忘" aria-label={'上移 ' + item.title}
              disabled={busy || index === 0} onClick={() => moveBy(item.id, -1)}><ArrowUp size={15} /></button>
            <button type="button" className="icon-button" title="下移备忘" aria-label={'下移 ' + item.title}
              disabled={busy || index === orderedIds.length - 1} onClick={() => moveBy(item.id, 1)}><ArrowDown size={15} /></button>
          </div>}
        </div>
        {editable && <div className="schedule-memo-actions">
          <button type="button" className="button subtle" disabled={busy} onClick={() => openPanel({ kind: 'form', item })}>
            <Plus size={14} />安排时间
          </button>
          {item.bucket === 'goal' && <button type="button" className="button subtle" disabled={busy}
            onClick={() => openPanel({ kind: 'goal', item })}>
            <Flag size={14} />{item.goalDay ? '修改考试日期' : '补充考试日期'}
          </button>}
        </div>}
      </li>
    );
  }

  const feedback = (text: string, error?: boolean) => (
    <p className={error ? 'error-text' : 'schedule-feedback'} role={error ? 'alert' : 'status'}>{text}</p>
  );
  let content: ReactNode;
  if (!visible) content = null;
  else if (!loaded) content = feedback('正在读取日程…');
  else if (!view) content = feedback('暂时无法读取日程，请重试。', true);
  else content = (
    <>
      {dated.length > 0 && <section className="schedule-section" aria-labelledby="schedule-deadlines">
        <h2 id="schedule-deadlines"><Flag size={16} />截止和日期事项</h2>
        <ul className="schedule-deadlines">{dated.map((item) => (
          <li key={item.kind + item.id} className="schedule-timed-row">
            <div className="schedule-time">{timeRange(item, day)}</div>
            <EventCard item={item} items={items} onSource={onSource} />
          </li>
        ))}</ul>
      </section>}
      <section className="schedule-section" aria-labelledby="schedule-fixed">
        <div className="schedule-section-heading">
          <h2 id="schedule-fixed"><Clock3 size={16} />固定安排</h2>
          {isToday && fixed.length > 0 && <button type="button" className="button subtle" onClick={() => {
            nowMarker.current?.scrollIntoView?.({ block: 'center' });
            nowMarker.current?.focus({ preventScroll: true });
          }}>定位现在</button>}
        </div>
        {(upcoming || ongoing) && <div className="schedule-up-next">
          <strong>{upcoming ? '下一项' : '正在进行'}</strong>
          <span>{upcoming?.title ?? ongoing?.title}</span>
          {upcoming?.startMs != null && <time dateTime={localTime(upcoming.startMs)}>{localTime(upcoming.startMs)}</time>}
          {(upcoming?.place ?? ongoing?.place) && <span className="schedule-up-next-place"><MapPin size={14} />{upcoming?.place ?? ongoing?.place}</span>}
        </div>}
        <ul className="schedule-timeline">
          {fixed.map((item, index) => (
            <Fragment key={item.id}>
              {isToday && index === nextIndex && wrapNow()}
              <li className="schedule-timed-row">
                <div className="schedule-time">{timeRange(item, day)}</div>
                <EventCard item={item} items={items} onSource={onSource}
                  past={item.startMs !== null && (day < today || (isToday && (item.endMs ?? item.startMs) <= now))} />
              </li>
            </Fragment>
          ))}
          {isToday && nextIndex < 0 && wrapNow()}
        </ul>
        {fixed.length === 0 && <div className="schedule-empty">
          <CalendarDays size={23} /><p>这一天还没有固定安排</p>
          <button type="button" className="button subtle" disabled={busy} onClick={() => openPanel({ kind: 'form' })}>添加安排</button>
        </div>}
      </section>
      <section className="schedule-section" aria-labelledby="schedule-memos">
        <div className="schedule-section-heading">
          <h2 id="schedule-memos"><NotebookPen size={16} />未排备忘</h2>
          {orderedIds.length > 0 && <button type="button" className="button subtle" disabled={busy} onClick={() => applyOrder([])}>
            <RotateCcw size={14} />恢复自动排序
          </button>}
        </div>
        {memos.length > 0 ? <ul className="schedule-memos">{memos.map(memoCard)}</ul> : <p className="schedule-empty-memos">没有未排备忘</p>}
      </section>
    </>
  );

  return (
    <section className="schedule-view" aria-labelledby="schedule-title">
      <header className="schedule-header">
        <div className="schedule-heading">
          <h1 id="schedule-title">{dayLabel(day)}</h1>
          <div className="schedule-date-controls" role="group" aria-label="日程日期">
            <button type="button" className="icon-button" aria-label="前一天" title="前一天" disabled={busy || day <= firstScheduleDay} onClick={() => pickDay(shiftDay(day, -1))}><ChevronLeft size={17} /></button>
            <button type="button" className="button subtle" disabled={busy} onClick={() => pickDay(localDay())}>今天</button>
            <button type="button" className="icon-button" aria-label="后一天" title="后一天" disabled={busy || day >= lastScheduleDay} onClick={() => pickDay(shiftDay(day, 1))}><ChevronRight size={17} /></button>
            <input type="date" aria-label="选择日期" value={day} min={firstScheduleDay} max={lastScheduleDay} disabled={busy} onChange={(event) => {
              if (event.target.value) pickDay(event.target.value);
            }} />
          </div>
        </div>
        <div className="schedule-header-actions">
          <button type="button" className="button subtle" onClick={onCompose}><NotebookPen size={15} />记备忘</button>
          <button type="button" className="button primary" disabled={busy} onClick={() => openPanel({ kind: 'form' })}><Plus size={16} />添加固定安排</button>
        </div>
      </header>
      <div className="schedule-scroll" ref={scroller} onScroll={(event) => {
        if (!view) return;
        position.day = day;
        position.scrollTop = event.currentTarget.scrollTop;
        pendingScroll.current = position.scrollTop;
      }}>
        <div className="schedule-content">
          {visible && !panel && message && feedback(message.text, message.error)}
          {visible && undo && <div className="schedule-undo">
            <span>可撤销上次添加的安排</span>
            <button type="button" className="button subtle" disabled={busy} onClick={() => revert(undo)}><Undo2 size={15} />撤销</button>
          </div>}
          {content}
          {visible && loaded && !view && <button type="button" className="button subtle" onClick={refresh}>重新读取</button>}
        </div>
      </div>
      {panel && <ScheduleDialog title={
        panel.kind === 'goal' ? '考试日期' : panel.kind === 'preview' ? '预览固定安排' : '添加固定安排'
      } busy={busy} onClose={closePanel}>
        {message?.error && feedback(message.text, true)}
        {standalone && <ScheduleForm day={day} busy={busy} hidden={panel.kind !== 'form'} onPreview={requestPreview} onClose={closePanel} />}
        {!standalone && panel.kind === 'form' && <ScheduleForm day={day} item={panel.item} busy={busy} onPreview={requestPreview} onClose={closePanel} />}
        {panel.kind === 'goal' && <GoalDateForm item={panel.item} busy={busy} onSave={(date) => savePlan(panel.item, date, panel.item.done)} onClose={closePanel} />}
        {panel.kind === 'preview' && <SchedulePreview preview={panel.data} busy={busy} onConfirm={() => confirm(panel.data)} onClose={closePanel} />}
      </ScheduleDialog>}
    </section>
  );
}
