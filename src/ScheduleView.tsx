import { WeekView } from './WeekView';
import { CalendarRange } from 'lucide-react';
import { useSurface } from './useSurface';
import { Greeting } from './Greetings';
import './greetings.css';
import { CurrentTime } from './Today';
import {
  AlertTriangle, ArrowDown, ArrowUp, Bell, CalendarDays, Check, ChevronLeft, ChevronRight, Clock3, Ellipsis,
  FileText, PanelRight, Flag, GripVertical, Link2, Lock, MapPin, NotebookPen, Pencil, Plus, RotateCcw, Shuffle, Undo2,
} from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type KeyboardEvent as ReactKeyboardEvent, type DragEvent, type ReactNode } from 'react';
import {
  confirmPlan, confirmSchedule, listSchedule, notePlan, planCandidates, previewPlan, previewSchedule, reorderSchedule, undoSchedule,
  type PlanDraft, type PlanPreview,
  type ScheduleDraft, type ScheduleItem, type SchedulePreview as PreviewData, type ScheduleView as ScheduleData,
} from './schedule';
import {
  dayLabel, GoalDateForm, lastScheduleDay, firstScheduleDay, localDay, localTime, ScheduleDialog, ScheduleForm, SchedulePreview, shiftDay, timeRange,
} from './ScheduleEditor';
import { DayPicker } from './DayPicker';
import { WindowOptions } from './WindowOptions';
import { MainClock } from './ClockControl';
import { canPlace, itemMinutes, PlannerEditor, PlannerPreview, type PlanIntent } from './PlannerEditor';
import { PlannerDragHandle, PlannerDrop, PlannerSuggestions, saveSuggestionPreference, suggestionsEnabled } from './PlannerSuggestions';

import {
  currentMemo, editableMemo, placeInGap, requestMemoTime, returnToMemos, setAgendaIntent, useAgenda,
  dueToday, eventStripe,
} from './agenda';
import { useTeachingWeek } from './teachingWeek';
import { settleAgendaRow, trackAgendaPointer } from './agendaGesture';
import { useCompletion } from './useCompletion';
import './agenda.css';

interface ScheduleViewProps {
  onSource: (id: string) => void;
  onCompose: () => void;
  refreshStamp: number;
  suggestionEntry?: number;
  requestWeek?: boolean;
  onWeekShown?: () => void;
  todayEntry?: number;
  onTodayShown?: () => void;
  onDayState?: (today: boolean) => void;
  countdownMinutes?: number;
  quickNote?: ReactNode;
  archive?: ReactNode;
}

type PlanPanel = { kind: 'plan'; intent?: PlanIntent; data?: PlanPreview };
type Panel =
  | { kind: 'form'; item?: ScheduleItem }
  | { kind: 'goal'; item: ScheduleItem }
  | { kind: 'preview'; data: PreviewData; item?: ScheduleItem }
  | PlanPanel;
type DayResult = { key: string; data: ScheduleData | null; revision: number };
type Undo = { id: string; day: string };

const position = { day: '', scrollTop: 0, followsToday: true };
const scrollByDay = new Map<string, number>();
function rememberOffset(day: string, offset: number) {
  scrollByDay.delete(day);
  scrollByDay.set(day, offset);
  if (scrollByDay.size > 32) scrollByDay.delete(scrollByDay.keys().next().value!);
}
type Region = 'timeline' | 'memo';
type Destination = { id: string; location: Region; target?: ScheduleItem; next?: ScheduleItem | null; after: boolean };

function ItemMeta({ item, current }: { item: ScheduleItem; current?: boolean }) {
  return (
    <div className="schedule-item-meta">
      {current && item.startMs != null && <time className="current-range">{localTime(item.startMs)}{item.endMs !== null && ' – ' + localTime(item.endMs)}</time>}
      {item.place && <span><MapPin size={14} />{item.place}</span>}
      {item.reminderMin != null && <span><Bell size={13} />{item.reminderMin === 0 ? '开始时提醒' : '提前 ' + item.reminderMin + ' 分钟提醒'}</span>}
    </div>
  );
}

function MemoActions({ title, children }: { title: string; children: ReactNode }) {
  const root = useRef<HTMLDetailsElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  function dismiss(restore = false) {
    if (!root.current?.open) return;
    root.current.open = false;
    if (restore) root.current.querySelector('summary')?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    const anchor = root.current?.querySelector('summary');
    const panel = popup.current;
    if (!open || !anchor || !panel || !root.current?.open) return;
    panel.showPopover?.();
    const position = () => {
      const r = anchor.getBoundingClientRect();
      const top = r.bottom + 5;
      const height = panel.offsetHeight;
      panel.style.left = Math.max(8, Math.min(innerWidth - panel.offsetWidth - 8, r.right - panel.offsetWidth)) + 'px';
      panel.style.top = Math.max(8, Math.min(innerHeight - height - 8,
        top + height <= innerHeight - 8 ? top : r.top - height - 5)) + 'px';
    };
    position();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(position) : null;
    observer?.observe(panel);
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) dismiss();
    };
    const close = () => dismiss();
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    document.addEventListener('scroll', outside, true);
    window.addEventListener('resize', position);
    window.addEventListener('blur', close);
    return () => {
      observer?.disconnect();
      if (panel.isConnected) panel.hidePopover?.();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('scroll', outside, true);
      window.removeEventListener('resize', position);
      window.removeEventListener('blur', close);
    };
  }, [open]);
  return <details ref={root} className="agenda-more" onToggle={event => setOpen(event.currentTarget.open)}
    onKeyDown={event => {
      if (event.key === 'Escape' && event.currentTarget.open && !event.nativeEvent.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        dismiss(true);
      }
    }}>
    <summary aria-label={title + ' 更多操作'} title="更多操作" className="icon-button"><Ellipsis size={17} /></summary>
    <div ref={popup} popover="manual" className="agenda-row-tools" role="group" aria-label={title + ' 操作'}
      onClick={event => { if ((event.target as Element).closest('button')) dismiss(true); }}
      onDragEnd={() => dismiss()}>
      {children}
    </div>
  </details>;
}

function ItemSource({ item, onSource }: { item: ScheduleItem; onSource: (id: string) => void }) {
  const { sourceId, evidence } = item;
  if (!evidence && !sourceId) return null;
  return (
    <div className="schedule-item-source">
      {evidence && <details className="schedule-evidence">
        <summary><Link2 size={13} />回查原文</summary>
        <blockquote>{evidence}</blockquote>
      </details>}
      {sourceId && <button type="button" className="button subtle schedule-source-button" onClick={() => onSource(sourceId)}>打开原文</button>}
    </div>
  );
}

function EventCard({ item, items, onSource, past, current, children }: {
  item: ScheduleItem;
  items: ScheduleItem[];
  onSource: (id: string) => void;
  past?: boolean;
  current?: boolean;
  children?: ReactNode;
}) {
  return (
    <article className={'schedule-event' + (item.conflict ? ' is-conflict' : '') + (past ? ' is-past' : '')}
      data-kind={item.kind} data-stripe={eventStripe(item.title)}>
      <div className="schedule-item-heading">
        <h3>{item.title}</h3>
        {item.kind === 'block' && <span className="schedule-bucket">执行块</span>}
        {item.kind === 'course' && <span className="schedule-bucket">课程</span>}
        {(item.kind === 'course' || item.kind === 'block') && item.locked && <span className="planner-lock"><Lock size={12} />已锁定</span>}
        {item.conflict && <span className="schedule-conflict"><AlertTriangle size={14} />时间冲突</span>}
      </div>
      <ItemMeta item={item} current={current} />
      {item.conflictWith.length > 0 && <p className="schedule-conflict-detail">
        与 {item.conflictWith.map((name) => {
          const other = items.find((entry) => entry.id !== item.id && (entry.id === name || entry.title === name));
          return other ? other.title + (other.place ? '（' + other.place + '）' : '') : name;
        }).join('、')} 重叠
      </p>}
      {item.kind === 'course' && item.reason && <p className="schedule-memo-reason">{item.reason}</p>}
      {(item.evidence || item.sourceId || children) && <div className="event-reveal">
        <div>
          <ItemSource item={item} onSource={onSource} />
          {children}
        </div>
      </div>}
    </article>
  );
}

function errorText(reason: unknown, fallback: string) {
  if (reason === 'stale_revision') return '日程已有更新。已重新读取，请重新预览。';
  if (reason === 'private') return '原文已被遮挡。请打开备忘查看可用的操作。';
  if (reason === 'invalid_input') return '请检查时间、标题与提醒分钟数。';
  if (reason === 'duplicate') return '这项安排已存在。';
  if (reason === 'conflict') return '与已有安排冲突，请选择其他时间。';
  if (reason === 'deadline') return '这段时间超出截止时间。';
  if (reason === 'past') return '已开始的安排或过去的时间无法调整。';
  if (reason === 'locked') return '这段时间已锁定。';
  return fallback;
}

export function ScheduleView({ onSource, onCompose, refreshStamp, quickNote, archive, requestWeek, onWeekShown, suggestionEntry = 0, todayEntry = 0, onTodayShown, onDayState, countdownMinutes = 10 }: ScheduleViewProps) {
  const [collapsed, setCollapsed] = useState(false);
  const restoreButton = useRef<HTMLButtonElement>(null);
  const memoPane = useRef<HTMLElement>(null);
  const returnPaneFocus = useRef(false);
  function toggleMemos() {
    returnPaneFocus.current = true;
    setCollapsed(value => !value);
  }
  useLayoutEffect(() => {
    if (!returnPaneFocus.current) return;
    returnPaneFocus.current = false;
    const target = collapsed ? restoreButton.current : memoPane.current?.querySelector<HTMLElement>('.day-tools .menu-toggle');
    target?.focus({ preventScroll: true });
  }, [collapsed]);
  useEffect(() => {
    const show = () => setCollapsed(false);
    window.addEventListener('mimo:reveal-entry', show);
    return () => window.removeEventListener('mimo:reveal-entry', show);
  }, []);
  const [historyDay, setHistoryDay] = useState('');
  const [weekOpen, showWeek] = useState(false);
  const [day, setDay] = useState(() => position.followsToday ? localDay() : position.day || localDay());
  const previousToday = useRef(localDay());

  const [turn, setTurn] = useState<'previous' | 'next' | null>(null);
  const [changingDay, setChangingDay] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [generation, setGeneration] = useState(0);
  // A wake requests a fresh read, but does not by itself revoke a matching day.
  const [wake, setWake] = useState(0);
  const [result, setResult] = useState<DayResult | null>(null);
  const [activePanel, setActivePanel] = useState<{ key: string; panel: Panel } | null>(null);
  const [standalone, setStandalone] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    if (requestWeek && visible && !busy) {
      showWeek(true);
      onWeekShown?.();
    }
  }, [requestWeek, visible, busy, onWeekShown]);
  const [message, setMessage] = useState<{ text: string; error?: boolean; undoId?: string | null; reverted?: boolean } | null>(null);
  const [dragTarget, setDragTarget] = useState<{ key: string; id: string; after: boolean } | null>(null);
  const [planningDrag, setPlanningDrag] = useState<{ key: string; item: ScheduleItem } | null>(null);
  const [recommend, setRecommend] = useState(suggestionsEnabled);
  const [suggestions, setSuggestions] = useState<{ key: string; items: ScheduleItem[] } | null>(null);
  const drag = useRef<{ item: ScheduleItem; timeline: boolean } | null>(null);
  const landing = useRef<{ id: string; timeline: boolean; rect: DOMRect; neighbors: Map<string, number> } | null>(null);
  const pointerStop = useRef<(() => void) | undefined>(undefined);
  const keyboardMove = useRef<Destination | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const moveFocus = useRef<{ id: string; timeline: boolean } | null>(null);
  const archiveAnchor = useRef<HTMLDivElement>(null);
  const [arrivals, setArrivals] = useState(0);
  useEffect(() => {
    if (!arrivals) return;
    const hide = () => setArrivals(0);
    const timer = window.setTimeout(hide, 1550);
    document.addEventListener('visibilitychange', hide, { once: true });
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [arrivals]);
  const draggingPlan = useRef(false);
  const planPreviewOpen = useRef(false);
  const previousEntry = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);
  const rightList = useRef<HTMLDivElement>(null);
  const nowMarker = useRef<HTMLLIElement>(null);
  const present = useRef(false);
  const operation = useRef(false);
  const currentKey = useRef('');
  const restoreOrderFocus = useRef('');
  const pendingScroll = useRef(day === position.day ? position.scrollTop : 0);
  const key = day + '/' + refreshStamp + '/' + generation;
  const loaded = visible && result?.key === key;
  const view = loaded ? result.data : null;
  // Keep only unchanged memo data through a date request. A new revision
  // (especially masking) or a hidden window must invalidate it immediately.
  const keepMemos = visible && changingDay && !loaded && result?.revision === refreshStamp;
  const memoSnapshot = keepMemos ? result.data : view;
  const freshPanel = visible && activePanel?.key === key ? activePanel.panel : null;
  const panel: Panel | null = freshPanel ?? (standalone ? { kind: 'form' } : null);
  const previewOpen = freshPanel?.kind === 'plan' && Boolean(freshPanel.data);
  const invalidated = visible && loaded && activePanel?.key !== key && activePanel?.panel.kind === 'plan' && !!activePanel.panel.data;
  const today = localDay(now);
  const isToday = day === today;
  const week = useTeachingWeek(day);
  const canPlan = day >= today;

  useEffect(() => {
    function restored(e: Event) {
      const detail = (e as CustomEvent<{ id: string; day: string | null; warning?: boolean }>).detail;
      restoreOrderFocus.current = 'memo:' + detail.id;
      setMessage({ reverted: true, text: detail.warning ? '已恢复，请核对位置' :
        detail.day ? '已放回' + dayLabel(detail.day).split('星期')[0] + '的日程' : '已放回备忘' });
      setCollapsed(false);
    }
    function stop() {
      pointerStop.current?.();
      endDrag();
    }
    window.addEventListener('mimo:restored', restored);
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('mimo:restored', restored);
      window.removeEventListener('blur', stop);
    };
  }, []);

  useLayoutEffect(() => {
    present.current = true;
    return () => { present.current = false; };
  }, []);

  useLayoutEffect(() => {
    currentKey.current = visible ? key : '';
    return () => {
      currentKey.current = '';
      landing.current = null;
      pointerStop.current?.();
      keyboardMove.current = null;
      drag.current = null;
      draggingPlan.current = false;
    };
  }, [key, visible]);
  useLayoutEffect(() => {
    planPreviewOpen.current = previewOpen;
  }, [previewOpen]);

  useEffect(() => {
    function hide() {
      showWeek(false);
      currentKey.current = '';
      drag.current = null;
      draggingPlan.current = false;
      setChangingDay(false);
      setTurn(null);
      setVisible(false);
      setActivePanel(null);
      // Hide the DOM immediately. Only the matching day/revision can be reused.
      if (scroller.current) pendingScroll.current = scroller.current.scrollTop;
      setAnnouncement('');
      setDragTarget(null);
      setPlanningDrag(null);
      setSuggestions(null);
      if (planPreviewOpen.current) setMessage({ text: '排程预览已关闭。请重新预览后再应用。' });
    }
    function show() {
      setNow(Date.now());
      setWake((value) => value + 1);
      setVisible(true);
    }
    function visibilityChanged() {
      if (document.hidden) hide();
      else show();
    }
    let tick: number;
    let previous = Date.now();
    function scheduleTick() {
      window.clearTimeout(tick);
      if (document.hidden) return;
      const time = Date.now();
      if (time < previous || time - previous > 90_000) setGeneration(v => v + 1);
      previous = time;
      setNow(time);
      tick = window.setTimeout(scheduleTick, 60_000 - time % 60_000);
    }
    scheduleTick();
    document.addEventListener('visibilitychange', scheduleTick);
    function cancelPlanningDrag(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        endDrag();
        draggingPlan.current = false;
        setPlanningDrag(null);
      }
    }
    // A desktop companion stays readable beside another active window.
    // Only an actually hidden document needs a fresh snapshot on return.
    function refocus() {
      if (!document.hidden) scheduleTick();
    }
    window.addEventListener('focus', refocus);
    window.addEventListener('pageshow', scheduleTick);
    window.addEventListener('keydown', cancelPlanningDrag);
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      window.clearTimeout(tick);
      document.removeEventListener('visibilitychange', scheduleTick);
      window.removeEventListener('focus', refocus);
      window.removeEventListener('pageshow', scheduleTick);
      window.removeEventListener('keydown', cancelPlanningDrag);
      document.removeEventListener('visibilitychange', visibilityChanged);
    };
  }, []);

  useEffect(() => {
    if (!visible) return;
    let live = true;
    function commit(data: ScheduleData | null) {
      if (!live || currentKey.current !== key) return;
      setResult({ key, data, revision: refreshStamp });
      setChangingDay(false);
    }
    void listSchedule(day).then(commit, () => commit(null));
    return () => { live = false; };
  }, [day, key, visible, refreshStamp, wake]);

  useEffect(() => {
    if (!suggestionEntry) { setSuggestions(null); return; }
    if (suggestionEntry <= previousEntry.current) return;
    previousEntry.current = suggestionEntry;
    if (!visible || !recommend || !canPlan) return;
    void planCandidates(day).then((items) => {
      if (currentKey.current === key) setSuggestions({ key, items });
    }, () => undefined);
  }, [canPlan, day, key, recommend, suggestionEntry, visible]);

  useLayoutEffect(() => {
    if (!view) return;
    if (scroller.current) scroller.current.scrollTop = pendingScroll.current;
    if (restoreOrderFocus.current) {
      const row = [scroller.current, rightList.current].flatMap(list =>
        [...(list?.querySelectorAll<HTMLElement>('[data-memo-id]') ?? [])])
        .find((element) => element.dataset.memoId === restoreOrderFocus.current);
      row?.scrollIntoView?.({ block: 'nearest' });
      row?.focus({ preventScroll: true });
      restoreOrderFocus.current = '';
    }
  }, [view]);

  useEffect(() => {
    if (!message?.reverted) return;
    const timer = window.setTimeout(() => setMessage(null), 3000);
    return () => window.clearTimeout(timer);
  }, [message]);

  useLayoutEffect(() => {
    if (todayEntry && !busy) setHistoryDay('');
  }, [todayEntry, busy]);

  useLayoutEffect(() => {
    if (!todayEntry || busy) return;
    onTodayShown?.();
    if (day !== localDay()) {
      scrollByDay.delete(localDay());
      pickDay(localDay());
    }
    else if (scroller.current) {
      pendingScroll.current = 0;
      scroller.current.scrollTop = 0;
    }
  });

  // Follow the calendar only if it was showing today. Defer a rollover until
  // the user finishes editing or moving the item they started yesterday.
  useLayoutEffect(() => {
    if (!visible || previousToday.current === today || busy || panel || drag.current) return;
    const follow = position.followsToday && day === previousToday.current;
    previousToday.current = today;
    if (follow) pickDay(today);
  });

  function pickDay(next: string) {
    if (next === day || next < firstScheduleDay || next > lastScheduleDay) return;
    if (view && scroller.current) rememberOffset(day, scroller.current.scrollTop);
    refresh();
    setHistoryDay('');
    setChangingDay(true);
    setTurn(next > day ? 'next' : 'previous');
    setActivePanel(null);
    position.followsToday = next === localDay();
    position.day = next;
    position.scrollTop = scrollByDay.get(next) ?? 0;
    pendingScroll.current = position.scrollTop;
    setDay(next);
    onDayState?.(next === localDay());
  }

  function refresh() {
    setChangingDay(false);
    setTurn(null);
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
          refresh();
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
      if (currentKey.current === key) openPanel({ kind: 'preview', data, item: panel?.kind === 'form' ? panel.item : undefined });
    }, '暂时无法生成预览，请重试。');
  }

  function requestPlan(input: PlanDraft, intent?: PlanIntent) {
    void run(async () => {
      const data = await previewPlan(input);
      if (currentKey.current === key) openPanel({ kind: 'plan', intent, data });
    }, '暂时无法生成预览，请重试。');
  }

  function confirmPlanning(data: PlanPreview) {
    const token = data.token;
    if (!token) return;
    void run(async () => {
      const receipt = await confirmPlan(token);
      if (!present.current) return;
      setActivePanel(null);
      if (receipt.undoId) setUndo({ id: receipt.undoId, day });
      setMessage({ text: receipt.duplicate ? '这项变更已应用。' : '已更新日程。', undoId: receipt.undoId });
      const movedCourse = data.changes.find(({ after }) => after?.kind === 'course')?.after;
      if (movedCourse && movedCourse.day !== day) pickDay(movedCourse.day);
      else refresh();
    }, '日程未更新，请重新预览。');
  }

  function confirm(data: PreviewData) {
    void run(async () => {
      const receipt = await confirmSchedule(data.token);
      if (!present.current) return;
      setActivePanel(null);
      setStandalone(false);
      if (receipt.undoId) setUndo({ id: receipt.undoId, day });
      setMessage({ text: receipt.duplicate ? '安排已存在。' : '已保存固定安排。', undoId: receipt.undoId });
      if (day === data.after.day) refresh();
      else pickDay(data.after.day);
    }, '安排未保存，请重新预览后重试。');
  }

  function revert(change: Undo) {
    if (busy || !undo || undo.id !== change.id) return;
    void run(async () => {
      try {
        await undoSchedule(change.id);
      } catch (reason) {
        if (present.current && reason === 'stale_revision') setUndo(null);
        throw reason;
      }
      if (!present.current) return;
      setUndo(null);
      setMessage({ text: '已撤销安排。', reverted: true });
      if (day === change.day) refresh();
      else pickDay(change.day);
    }, '暂时无法撤销这项安排。');
  }

  const items = memoSnapshot?.items ?? [];
  const { before, tasks, notes, complete, work } = useAgenda(items, memoSnapshot?.day ?? day, now);
  const completion = useCompletion(complete);
  useLayoutEffect(() => {
    const move = landing.current;
    if (!move || !view || busy) return;
    landing.current = null;
    const host = move.timeline ? scroller.current : rightList.current;
    settleAgendaRow(host, move.id, move.rect);
    if (!host || !move.neighbors.size || document.hidden || document.documentElement.dataset.motion === 'reduced'
      || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    for (const row of host.querySelectorAll<HTMLElement>('[data-memo-id]')) {
      const old = move.neighbors.get(row.dataset.memoId!);
      if (old === undefined || row.dataset.memoId === move.id) continue;
      const dy = old - row.getBoundingClientRect().top;
      if (Math.abs(dy) < 1 || Math.abs(dy) > 110) continue;
      row.querySelector<HTMLElement>('.agenda-row-line')?.animate?.(
        [{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }],
        { duration: 205, easing: 'cubic-bezier(.2,.75,.24,1)' });
    }
  });
  useLayoutEffect(() => {
    const target = moveFocus.current;
    if (!target || !view) return;
    const host = target.timeline ? scroller.current : rightList.current;
    const row = [...(host?.querySelectorAll<HTMLElement>('[data-memo-id]') ?? [])]
      .find((element) => element.dataset.memoId === target.id);
    if (!row) return;
    moveFocus.current = null;
    row.scrollIntoView?.({ block: 'nearest' });
    row.querySelector<HTMLElement>('.agenda-grip')?.focus({ preventScroll: true });
  }, [view, tasks, notes, before]);
  const timed = items.filter((item) => item.kind === 'fixed' || item.kind === 'block' || item.kind === 'course')
    .sort((a, b) => (a.startMs ?? Infinity) - (b.startMs ?? Infinity));
  const dated = items.filter((item) => item.kind === 'deadline' || (item.kind === 'unassigned' && item.id.startsWith('entry:') && item.day !== ''));
  const memos = items.filter((item) => item.kind === 'unassigned' && (!item.id.startsWith('entry:') || item.day === ''));
  const orderedIds = memos.filter(editableMemo).map((item) => item.id);
  const confirmed = memos.filter((item) => !editableMemo(item));
  const visibleIds = new Set([...tasks, ...notes].map(item => item.id));
  const positions = new Map<ScheduleItem, number>();
  tasks.forEach((item, index) => positions.set(item, index));
  notes.forEach((item, index) => positions.set(item, index));
  const recent = tasks.filter((item) => item.missed || item.bucket !== 'later');
  const later = tasks.filter((item) => !item.missed && item.bucket === 'later');
  const manualOrder = tasks.some((item) => item.locked);
  const nextIndex = timed.findIndex((item) => item.startMs !== null && item.startMs > now);
  const upcoming = isToday && nextIndex >= 0 ? timed[nextIndex] : null;
  const ongoing = isToday ? timed.find((item) => item.startMs !== null && item.endMs !== null && item.startMs <= now && item.endMs > now) : null;
  const primary = ongoing ?? upcoming;
  // Fold only concluded events. Keep their anchored tasks and conflicts independently visible.
  const pastEvents = new Set(isToday && primary ? timed.filter((entry) => !entry.conflict && !entry.conflictWith.length &&
    entry.startMs !== null && (entry.endMs ?? entry.startMs) <= now && !before(entry.id).length) : []);
  const folded = historyDay !== day && pastEvents.size > 0;
  const history = useSurface(!folded && pastEvents.size ? day : null, visible && !!view && pastEvents.size > 0);
  const hidingPast = folded && history.shown === day;
  const assigned = new Set(timed.filter((item) => item.kind === 'block').map((item) => item.parentId));
  const suggestedItems = (visible && recommend && suggestions?.key === key ? suggestions.items ?? [] : [])
    .filter((item) => canPlace(item) && item.bucket !== 'note' && !assigned.has(item.id) && (item.dueMs === null || item.dueMs > now));

  function openPlacement(item?: ScheduleItem, start?: number) {
    openPanel({ kind: 'plan', intent: { kind: 'place', item, start } });
  }

  function startPlanningDrag(event: DragEvent<HTMLElement>, item: ScheduleItem) {
    if (busy || !canPlan || currentKey.current !== key) {
      event.preventDefault();
      return;
    }
    draggingPlan.current = true;
    event.stopPropagation();
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-mimo-block', item.id);
    setPlanningDrag({ key, item });
  }

  function endPlanningDrag() {
    draggingPlan.current = false;
    setPlanningDrag(null);
  }

  function dropPlanningDrag(item: ScheduleItem, start?: number) {
    if (!draggingPlan.current || currentKey.current !== key) return;
    endPlanningDrag();
    openPlacement(item, start);
  }

  function removeFromPlan(item: ScheduleItem) {
    requestPlan({ day, action: item.kind === 'course' ? 'courseCancel' : 'remove', tasks: [{ id: item.id, rev: item.rev }] });
  }

  function placeActions(item: ScheduleItem) {
    if (!canPlan || !canPlace(item)) return null;
    return <>
      <PlannerDragHandle item={item} disabled={busy} onStart={startPlanningDrag} onEnd={endPlanningDrag} />
      <button type="button" className="button subtle" disabled={busy} onClick={() => openPlacement(item)}>留执行时间</button>
    </>;
  }

  function timedActions(item: ScheduleItem) {
    if (item.kind === 'fixed' && item.sourceLabel === '手动安排') {
      return <div className="schedule-memo-actions event-edit">
        <button type="button" className="icon-button" title="编辑安排" aria-label="编辑安排"
          disabled={busy} onClick={() => openPanel({ kind: 'form', item })}><Pencil size={16} /></button>
      </div>;
    }
    if (item.startMs === null || item.startMs <= now || !canPlan) return null;
    if (item.kind === 'block' && item.parentId) {
      const startMs = item.startMs;
      return <div className="schedule-memo-actions">
        {!item.locked && <PlannerDragHandle item={item} disabled={busy} onStart={startPlanningDrag} onEnd={endPlanningDrag} />}
        <button type="button" className="button subtle" disabled={busy} onClick={() => {
          if (item.locked) requestPlan({ day, action: 'place', startMs, tasks: [{ id: item.id, rev: item.rev, minutes: itemMinutes(item), locked: false }] });
          else openPlacement(item);
        }}>{item.locked ? '解锁时间' : '编辑时间'}</button>
        {!item.locked && <button type="button" className="button subtle" disabled={busy} onClick={() => removeFromPlan(item)}>放回备忘</button>}
      </div>;
    }
    if (item.kind === 'course' && !item.locked) {
      return <div className="schedule-memo-actions">
        <button type="button" className="button subtle" disabled={busy} onClick={() => openPanel({ kind: 'plan', intent: { kind: 'course', item } })}>本次调课</button>
        <button type="button" className="button subtle" disabled={busy} onClick={() => removeFromPlan(item)}>本次停课</button>
      </div>;
    }
    return null;
  }

  function applyOrder(ids: string[], focus = '', fromGap?: ScheduleItem) {
    void run(async () => {
      try {
        await reorderSchedule(day, ids);
      } catch (reason) {
        landing.current = null;
        moveFocus.current = null;
        throw reason;
      }
      if (fromGap) {
        try { returnToMemos(fromGap); }
        catch {
          landing.current = null;
          moveFocus.current = null;
          refresh();
          setMessage({ text: '顺序已更新，待办仍在原来的课间。请重试放回。', error: true });
          return;
        }
      }
      if (!present.current) return;
      restoreOrderFocus.current = focus;
      const due = tasks.find((item) => dueToday(item, today) && ids.indexOf(item.id) > ids.indexOf(focus)
        && ids.indexOf(item.id) > orderedIds.indexOf(item.id));
      setMessage({ text: due ? '顺序已调整，还有「' + due.title.slice(0, 26) + '」今天截止。'
        : ids.length ? '已保存备忘顺序。' : '已恢复自动排序。' });
      refresh();
    }, '备忘顺序未保存。');
  }

  function moveBy(item: ScheduleItem, offset: number) {
    const list = item.bucket === 'note' ? notes : tasks;
    const target = list[list.indexOf(item) + offset];
    if (!target) return;
    reorder(item.id, target.id, offset > 0);
  }

  function reorder(from: string, target: string, after: boolean, fromGap?: ScheduleItem) {
    if (from === target || !orderedIds.includes(from) || !visibleIds.has(target)) return;
    const next = orderedIds.filter((id) => id !== from);
    const index = next.indexOf(target);
    if (index < 0) return;
    next.splice(index + (after ? 1 : 0), 0, from);
    if (next.some((id, i) => id !== orderedIds[i])) applyOrder(next, from, fromGap);
    else if (fromGap) returnToMemos(fromGap);
  }

  function beginDrag(event: DragEvent, item: ScheduleItem, timeline: boolean) {
    if (event.defaultPrevented || busy || currentKey.current !== key) return event.preventDefault();
    event.stopPropagation();
    drag.current = { item, timeline };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-mimo-agenda', item.id);
  }

  function endDrag() {
    drag.current = null;
    keyboardMove.current = null;
    setAnnouncement('');
    setDragTarget(null);
  }

  function allowed(point: Destination) {
    const from = drag.current;
    if (!from || busy || currentKey.current !== key || completion.pending(from.item)) return false;
    const { item, timeline } = from;
    const { location, target, after, next } = point;
    const toTimeline = location === 'timeline';
    if (target && completion.pending(target)) return false;
    if (target?.id === item.id && timeline === toTimeline) return false;
    if (!toTimeline) return !target || (target.bucket === 'note') === (item.bucket === 'note');
    const anchor = target?.startMs != null && !after ? target : next;
    return canPlan && item.bucket !== 'goal' && !item.done && !(anchor?.startMs != null && anchor.startMs <= Date.now());
  }

  function previewMove(point: Destination | null) {
    if (!point || !allowed(point)) { setDragTarget(null); return; }
    const { id, after } = point;
    setDragTarget((value) => value?.key === key && value.id === id && value.after === after ? value : { key, id, after });
  }

  function commitMove(point: Destination) {
    const from = drag.current;
    if (!from || !allowed(point)) { endDrag(); return; }
    const { item, timeline } = from;
    const { location, target, after, next } = point;
    const toTimeline = location === 'timeline';
    const source = timeline ? scroller.current : rightList.current;
    const origin = document.querySelector('.agenda-lift') ?? [...(source?.querySelectorAll<HTMLElement>('[data-memo-id]') ?? [])]
      .find((node) => node.dataset.memoId === item.id);
    if (origin) {
      const host = toTimeline ? scroller.current : rightList.current;
      const neighbors = new Map<string, number>();
      if (host && document.documentElement.dataset.motion !== 'reduced' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        const bounds = host.getBoundingClientRect();
        for (const row of host.querySelectorAll<HTMLElement>('[data-memo-id]')) {
          const rect = row.getBoundingClientRect();
          if (rect.bottom >= bounds.top && rect.top <= bounds.bottom) neighbors.set(row.dataset.memoId!, rect.top);
        }
      }
      landing.current = { id: item.id, timeline: toTimeline, rect: origin.getBoundingClientRect(), neighbors };
    }
    const anchor = target?.startMs != null && !after ? target : next ?? null;
    if (keyboardMove.current && (timeline !== toTimeline || toTimeline)) moveFocus.current = { id: item.id, timeline: toTimeline };
    endDrag();
    try {
      if (toTimeline) {
        const siblings = before(anchor?.id ?? null).filter((entry) => entry.id !== item.id);
        const position = target?.kind === 'unassigned' ? siblings.findIndex((entry) => entry.id === target.id) + Number(after)
          : target && after ? 0 : siblings.length;
        placeInGap(item, day, anchor, siblings[position]?.id);
      } else {
        if (target && (target.bucket === 'note') === (item.bucket === 'note')) reorder(item.id, target.id, after, timeline ? item : undefined);
        else if (timeline) returnToMemos(item);
        else if (!target && !timeline) {
          const last = (item.bucket === 'note' ? notes : tasks).at(-1);
          if (last) reorder(item.id, last.id, true);
        }
      }
      setMessage(null);
    } catch {
      landing.current = null;
      moveFocus.current = null;
      setMessage({ text: '本机未能保存位置，请重试。', error: true });
    }
  }

  function destination(location: Region, target?: ScheduleItem, next?: ScheduleItem | null): Destination {
    return { location, target, next, after: false, id: location + '/' + (target?.id ?? '') };
  }

  // Only build a list of possible positions when a gesture starts.
  function destinations() {
    return [
      ...timed.flatMap((item, index) => [
        ...before(item.id).map((task) => destination('timeline', task, item)),
        destination('timeline', item, timed[index + 1]),
      ]),
      ...before(null).map((task) => destination('timeline', task, null)),
      destination('timeline'),
      ...[...tasks, ...notes].map((item) => destination('memo', item)),
      destination('memo'),
    ];
  }

  function pointer(event: PointerEvent<HTMLElement>, item: ScheduleItem, timeline: boolean) {
    pointerStop.current?.();
    if (keyboardMove.current) endDrag();
    const positions = new Map(destinations().map((point) => [point.id, point]));
    pointerStop.current = trackAgendaPointer(event, {
      start: () => { drag.current = { item, timeline }; },
      hover: (node, y, commit) => {
        const point = positions.get(node?.dataset.agendaTarget ?? '');
        if (!point || !node) { previewMove(null); return; }
        const rect = node.getBoundingClientRect();
        const hit = { ...point, after: !!point.target && y >= rect.top + rect.height / 2 };
        if (commit) commitMove(hit);
        else previewMove(hit);
      },
      cancel: endDrag,
    });
  }

  function keyMove(event: ReactKeyboardEvent<HTMLButtonElement>, item: ScheduleItem, timeline: boolean) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const action = event.key;
    if (action === 'Tab' || action === 'Escape') { endDrag(); return; }
    if (!['Enter', ' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(action)) return;
    event.preventDefault();
    if (event.repeat && (action === 'Enter' || action === ' ')) return;
    if (keyboardMove.current && (action === 'Enter' || action === ' ')) {
      commitMove(keyboardMove.current);
      return;
    }
    drag.current = { item, timeline };
    const location = action === 'ArrowLeft' ? 'timeline' : action === 'ArrowRight' ? 'memo'
      : keyboardMove.current?.location ?? (timeline ? 'memo' : 'timeline');
    const options = destinations().filter((p) => p.location === location && allowed(p));
    const index = options.findIndex((p) => p.id === keyboardMove.current?.id);
    const change = action === 'ArrowUp' ? -1 : action === 'ArrowDown' ? 1 : 0;
    const cursor = action === 'Home' || index < 0 && action !== 'End' ? 0 :
      action === 'End' ? options.length - 1 : Math.max(0, Math.min(options.length - 1, index + change));
    const point = options[cursor];
    if (!point) { endDrag(); return; }
    keyboardMove.current = point;
    previewMove(point);
    const text = location === 'timeline' ? '日程' : '备忘';
    setAnnouncement(text + (point.target ? ' · ' + point.target.title.slice(0, 24) + '之前' : '末尾') + '，方向键移动，回车放下，Esc 取消');
    const host = location === 'timeline' ? scroller.current : rightList.current;
    if (!point.target && host) host.scrollTop = host.scrollHeight;
    else [...(host?.querySelectorAll<HTMLElement>('[data-agenda-target]') ?? [])]
      .find((el) => el.dataset.agendaTarget === point.id)?.scrollIntoView?.({ block: 'nearest' });
  }

  function dropArea(location: Region, target?: ScheduleItem, next?: ScheduleItem | null) {
    const point: Destination = destination(location, target, next);
    function handler(event: DragEvent) {
      if (!drag.current) return;
      event.stopPropagation();
      const rect = event.currentTarget.getBoundingClientRect();
      const hit = { ...point, after: !!target && event.clientY >= rect.top + rect.height / 2 };
      if (allowed(hit)) event.preventDefault();
      if (event.type === 'drop') commitMove(hit);
      else previewMove(hit);
    }
    return {
      onDragOver: handler,
      onDrop: handler,
      'data-agenda-target': point.id,
      'data-drop': dragTarget?.key === key && dragTarget.id === point.id ? dragTarget.after ? 'after' : 'before' : undefined,
    };
  }

  function toggleType(item: ScheduleItem) {
    if (!item.sourceId) return;
    try {
      setAgendaIntent(item.sourceId, { kind: item.bucket === 'note' ? 'task' : 'note', dueMs: item.dueMs }, true);
    } catch {
      setMessage({ text: '本机未能保存分类，请重试。', error: true });
    }
  }

  function addTime(item: ScheduleItem) {
    void run(async () => {
      const memo = await currentMemo(item);
      if (currentKey.current === key) requestMemoTime(memo, day);
    }, '无法读取待补时间的备忘，请重试。');
  }

  function finish(item: ScheduleItem, control: HTMLElement) {
    if (item.done) return savePlan(item, item.goalDay, false);
    setMessage(null);
    const row = control.closest<HTMLElement>('.agenda-row');
    void completion.archive(item, row, () => {
      if (present.current) {
        setResult((old) => !old?.data ? old : { ...old, data: { ...old.data,
          items: old.data.items.filter((other) => other.id !== item.id || (other.sourceRev ?? other.rev) !== (item.sourceRev ?? item.rev)),
        } });
        if (!document.hidden && archiveAnchor.current) setArrivals(n => n + 1);
        const icon = archiveAnchor.current?.querySelector('.shelf-trigger svg');
        if (document.documentElement.dataset.motion !== 'reduced' && icon?.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          icon.animate([{ translate: '0 -3px' }, { translate: '0 1px' }, { translate: '0' }], { duration: 190 });
        }
      }
    }, (error) => {
      if (!present.current) return;
      if (error === 'private' || error === 'stale_revision') refresh();
      setMessage({ text: errorText(error, '归档失败，待办已保留。请重试。'), error: true });
    });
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

  function memoCard(item: ScheduleItem, gap?: { next: ScheduleItem | null }) {
    const editable = editableMemo(item);
    const goalExpired = item.goalDay !== null && item.goalDay < today;
    const note = item.bucket === 'note';
    const task = editable && !note && item.bucket !== 'goal';
    const list = note ? notes : tasks;
    const index = positions.get(item) ?? -1;
    const saving = completion.pending(item);
    const checked = item.done || saving;
    const due = item.dueMs;
    const timeline = !!gap;
    const draggable = editable && !busy && !item.done && !saving;
    const dragProps = {
      draggable,
      onDragStart: (event: DragEvent) => beginDrag(event, item, timeline),
      onDragEnd: endDrag,
    };
    return (
      <li key={item.id} data-memo-id={item.id} tabIndex={-1} data-saving={saving || undefined}
        onPointerDown={draggable ? (event) => pointer(event, item, timeline) : undefined}
        className={'agenda-row' + (timeline ? ' agenda-gap' : '') + (item.missed ? ' is-missed' : '')}
        {...dragProps} {...dropArea(timeline ? 'timeline' : 'memo', item, gap?.next)}>
        <div className="agenda-row-line">
          {task ? <label className="agenda-check" title={checked ? '恢复待办' : '完成并归档'}>
            <input type="checkbox" checked={checked} aria-label={(checked ? '恢复 ' : '完成 ') + item.title}
              disabled={busy || saving} onChange={(event) => finish(item, event.currentTarget)} />
            {checked && <Check size={14} aria-hidden="true" />}
          </label> : <FileText className="note-glyph" size={18} aria-hidden="true" />}
          <button className="agenda-row-name" type="button" title={item.title} {...dragProps}
            onClick={() => item.sourceId && onSource(item.sourceId)} disabled={!item.sourceId || saving}>
            <span className={checked ? 'is-checked' : undefined}>{item.title}</span>
            {!timeline && item.taskDay && !due && <small>{dayLabel(item.taskDay).replace('星期', ' 周')}</small>}
            {!timeline && due != null && <small className={due <= now ? 'is-late' : undefined}>
              {localDay(due) !== today && dayLabel(localDay(due)).split('星期')[0] + ' '}{localTime(due)} 截止
            </small>}
            {item.goalDay && <small>{goalExpired ? '待回顾' : '考试日期'} · {dayLabel(item.goalDay)}</small>}
          </button>
          {draggable && <button type="button" className="agenda-grip" title="拖动，或用方向键移动，回车放下"
            aria-label={'移动 ' + item.title} onKeyDown={(event) => keyMove(event, item, timeline)}
            onBlur={() => { if (keyboardMove.current) endDrag(); }}>
            <GripVertical size={16} />
          </button>}
          <MemoActions title={item.title}>
              {!timeline && editable && list.length > 1 && <>
                <button type="button" className="icon-button" title="上移备忘" aria-label={'上移 ' + item.title}
                  disabled={busy || index === 0} onClick={() => moveBy(item, -1)}><ArrowUp size={15} /></button>
                <button type="button" className="icon-button" title="下移备忘" aria-label={'下移 ' + item.title}
                  disabled={busy || index === list.length - 1} onClick={() => moveBy(item, 1)}><ArrowDown size={15} /></button>
              </>}
              {timeline && <button type="button" className="button subtle" disabled={busy}
                onClick={() => void run(async () => returnToMemos(item), '本机未能保存位置。')}>放回备忘</button>}
              {editable && <button type="button" className="button subtle" disabled={busy}
                onClick={() => toggleType(item)}>{note ? '转为待办' : '转为随手记'}</button>}
              {canPlan && canPlace(item) && <button type="button" className="button subtle planner-drag"
                disabled={busy} draggable={!busy} title="点击或拖到时间线上安排执行时间"
                onDragStart={event => startPlanningDrag(event, item)} onDragEnd={endPlanningDrag}
                onClick={() => openPlacement(item)}><Clock3 size={14} />安排时间</button>}
              {editable && <button type="button" className="button subtle" disabled={busy} onClick={() => openPanel({ kind: 'form', item })}>
                <Plus size={14} />设为固定安排
              </button>}
              {editable && item.bucket === 'goal' && <button type="button" className="button subtle" disabled={busy}
                onClick={() => openPanel({ kind: 'goal', item })}><Flag size={14} />{item.goalDay ? '修改考试日期' : '补充考试日期'}</button>}
              <ItemMeta item={item} />
              <ItemSource item={item} onSource={onSource} />
          </MemoActions>
        </div>
      </li>
    );
  }

  function group(title: string, entries: ScheduleItem[]) {
    const focusId = restoreOrderFocus.current || (!moveFocus.current?.timeline ? moveFocus.current?.id : undefined);
    const moveTo = keyboardMove.current?.location === 'memo' ? keyboardMove.current.target?.id : undefined;
    return entries.length ? <AgendaGroup key={title} title={title} entries={entries}
      focusId={focusId} moveTo={moveTo} card={item => memoCard(item)} /> : null;
  }

  const feedback = (text: string, error?: boolean) => (
    <p className={error ? 'error-text' : 'schedule-feedback'} role={error ? 'alert' : 'status'}>{text}</p>
  );
  const lastDay = useRef<{ revision: number; content: ReactNode } | null>(null);
  const undoMessage = undo && message?.undoId === undo.id && !panel ? message.text : null;
  let content: ReactNode;
  if (!visible) content = null;
  else if (!loaded) content = keepMemos && lastDay.current?.revision === refreshStamp
    ? <div inert className="previous-day" aria-hidden="true">{lastDay.current.content}</div>
    : <p className="day-loading" role="status">正在读取日程…</p>;
  else if (!view) content = feedback('暂时无法读取日程，请重试。', true);
  else content = (
    <div className="day-items" data-turn={turn ?? undefined} key={'day/' + day}
      onAnimationEnd={(event) => { if (event.target === event.currentTarget) setTurn(null); }}>
      {dated.length > 0 && <section className="schedule-section agenda-dates" aria-labelledby="schedule-deadlines">
        <h2 id="schedule-deadlines"><Flag size={16} />截止和日期事项</h2>
        <ul className="schedule-deadlines">{dated.map((item) => (
          <li key={item.kind + item.id} className="schedule-timed-row">
            <div className="schedule-time">{timeRange(item, day)}</div>
            <EventCard item={item} items={items} onSource={onSource}>
              {canPlan && canPlace(item) && <div className="schedule-memo-actions">{placeActions(item)}</div>}
            </EventCard>
          </li>
        ))}</ul>
      </section>}
      <section className="schedule-section" aria-labelledby="schedule-fixed">
        <div className="schedule-section-heading">
          <h2 id="schedule-fixed"><Clock3 size={16} />{timed.some((item) => item.kind === 'block' || item.kind === 'course') ? '时间安排' : '固定安排'}</h2>
          {isToday && timed.length > 0 && <button type="button" className="button subtle" onClick={() => {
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
        {work.length > 0 && <ul className="agenda-work">{work.map((item) =>
          <li key={item.id}><button type="button" disabled={busy} onClick={() => addTime(item)}>
            <Clock3 size={15} /><span>{item.title}</span><small>待补时间</small>
          </button></li>)}</ul>}
        {pastEvents.size > 0 && <button type="button" className="day-history" aria-expanded={!folded}
          onClick={() => setHistoryDay(folded ? day : '')}>
          <ChevronRight size={14} aria-hidden="true" />已结束 · {pastEvents.size}
        </button>}
        <ul className="schedule-timeline" data-active={!!ongoing || undefined} {...dropArea('timeline')}>
          {timed.map((item, index) => (
            <Fragment key={item.id}>
              {isToday && index === nextIndex && wrapNow()}
              {ongoing && upcoming === item && <li className="coming-label">接下来</li>}
              {before(item.id).map((task) => memoCard(task, { next: item }))}
              <li className={'schedule-timed-row' + (primary === item ? ' is-current' : '')}
                hidden={folded && !hidingPast && pastEvents.has(item)}
                inert={hidingPast && pastEvents.has(item)}
                data-history={pastEvents.has(item) ? folded ? 'closing' : 'open' : undefined}
                data-future={item.startMs !== null && item.startMs > now && primary !== item || undefined}
                {...dropArea('timeline', item, timed[index + 1])}>
                {primary === item && <CurrentTime item={item} running={!!ongoing}
                  threshold={countdownMinutes} onBoundary={setNow} />}
                <div className="schedule-time" title={timeRange(item, day)}>
                  {item.startMs !== null ? <>
                    <span>{localTime(item.startMs)}</span>
                    {item.endMs != null && <span className="time-end event-reveal"><span>–{localTime(item.endMs)}</span></span>}
                  </> : timeRange(item, day)}
                </div>
                <EventCard item={item} items={items} onSource={onSource}
                  current={primary === item} past={item.startMs !== null && (day < today || (isToday && (item.endMs ?? item.startMs) <= now))}>
                  {timedActions(item)}
                </EventCard>
              </li>
            </Fragment>
          ))}
          {isToday && nextIndex < 0 && timed.length > 0 && wrapNow()}
          {before(null).map((task) => memoCard(task, { next: null }))}
        </ul>
        {!timed.length && !work.length && !before(null).length && <div className="schedule-empty">
          <CalendarDays size={23} aria-hidden="true" /><p>{isToday ? '今天还没有固定安排' : '这一天还没有固定安排'}</p>
        </div>}
      </section>
    </div>
  );

  useLayoutEffect(() => {
    if (view) lastDay.current = { revision: refreshStamp, content };
    else if (!keepMemos) lastDay.current = null;
  });

  return (
    <section className="schedule-view agenda" aria-labelledby="schedule-title" data-collapsed={collapsed}>
      <section className="agenda-left">
        {isToday && <Greeting now={now} />}
        <header className="agenda-title">
          <h1 id="schedule-title">{isToday ? '今天' : day === shiftDay(today, 1) ? '明天' : day === shiftDay(today, -1) ? '昨天' : '日程'}</h1>
          <MainClock stamp={refreshStamp} />
          {collapsed && <button type="button" className="icon-button day-restore" ref={restoreButton} title="展开备忘" aria-label="展开备忘" aria-expanded={false} onClick={toggleMemos}><PanelRight size={18}/></button>}
        </header>
        <div className="agenda-date">
          <DayPicker day={day} today={today} disabled={busy} onChange={pickDay} />
          {week !== null && <span className="agenda-week">第{week}周</span>}
          <div className="schedule-date-controls" role="group" aria-label="日程日期">
            <button type="button" className="icon-button" aria-label="一周安排" title="一周安排" disabled={busy} onClick={() => showWeek(true)}><CalendarRange size={16}/></button>
            <button type="button" className="button subtle jump-today" hidden={isToday} disabled={busy} onClick={() => pickDay(localDay())}>今天</button>
            <button type="button" className="icon-button" aria-label="前一天" title="前一天" disabled={busy || day <= firstScheduleDay} onClick={() => pickDay(shiftDay(day, -1))}><ChevronLeft size={17} /></button>
            <button type="button" className="icon-button" aria-label="后一天" title="后一天" disabled={busy || day >= lastScheduleDay} onClick={() => pickDay(shiftDay(day, 1))}><ChevronRight size={17} /></button>
          </div>
        </div>
        {weekOpen && visible && <WeekView key={refreshStamp} day={day} today={today} close={() => { showWeek(false); onDayState?.(isToday); }} pick={date => {
          showWeek(false);
          if (day === date) onDayState?.(isToday);
          else pickDay(date);
        }}/>}
        <div className="agenda-scroll" aria-busy={!loaded} ref={scroller} {...dropArea('timeline')} onScroll={(event) => {
          if (!view) return;
          position.day = day;
          position.scrollTop = event.currentTarget.scrollTop;
          pendingScroll.current = position.scrollTop;
        }}>
          {visible && !panel && message && !undoMessage && !message.reverted && feedback(message.text, message.error)}
          {visible && view?.cancelledCourseReview && feedback('已停课的课程在来源中有变动。请核对当天课表，本地仍保留停课记录。')}
          {invalidated && !message && feedback(errorText('stale_revision', ''), true)}
          {visible && planningDrag?.key === key && <PlannerDrop occupied={timed} item={planningDrag.item} day={day} now={now}
            onPlace={(start) => dropPlanningDrag(planningDrag.item, start)} onRemove={() => {
              if (!draggingPlan.current || currentKey.current !== key) return;
              endPlanningDrag();
              removeFromPlan(planningDrag.item);
            }} />}
          {visible && view && suggestedItems.length > 0 && <PlannerSuggestions key={day} day={day} items={suggestedItems} busy={busy}
            onPlace={openPlacement} onDragStart={startPlanningDrag} onDragEnd={endPlanningDrag} />}
          {content}
          {visible && loaded && !view && <button type="button" className="button subtle" onClick={refresh}>重新读取</button>}
        </div>
        <footer className="agenda-actions" data-undo={!!undo || undefined}>
          {visible && !panel && message?.reverted && <span className="schedule-reverted" role="status">{message.text}</span>}
          {!quickNote && <button type="button" className="button subtle" onClick={onCompose}><NotebookPen size={15} />记备忘</button>}
          {canPlan && <button type="button" className="button subtle" aria-label="调整安排" disabled={busy || !view} onClick={() => openPanel({ kind: 'plan', intent: { kind: 'adjust' } })}>
            <Shuffle size={15} />调整安排
          </button>}
          {visible && undo && <div className="schedule-undo">
            <span role="status" className="sr-only">{undoMessage ?? '上次日程变更'}</span>
            <button type="button" className="button subtle" title={undoMessage ?? '撤销上次日程变更'}
              disabled={busy} onClick={() => revert(undo)}><Undo2 size={15} />撤销</button>
          </div>}
          <button type="button" className="button subtle add-schedule" aria-label="添加日程" disabled={busy} onClick={() => openPanel({ kind: 'form' })}><Plus size={18} />添加日程</button>
        </footer>
      </section>

      <section className="agenda-right" ref={memoPane} inert={collapsed} aria-labelledby="schedule-memos" {...dropArea('memo')}>
        <header className="agenda-title">
          <h2 id="schedule-memos">备忘</h2>
          <WindowOptions className="day-tools" label="备忘与排程选项">
            <div className="schedule-section-heading">
              <span className="sr-only">未排备忘</span>
              <div className="planner-heading-actions">
                <button type="button" className="button subtle" onClick={toggleMemos}><PanelRight size={16} />收起备忘</button>
                {canPlan && <button type="button" className="button subtle" disabled={busy || !view} onClick={() => openPlacement()}>选择事项</button>}
                {view && orderedIds.length > 0 && <button type="button" className="button subtle" disabled={busy} onClick={() => applyOrder([])}>
                  <RotateCcw size={14} />恢复自动排序
                </button>}
              </div>
            </div>
            {visible && view && <label className="planner-check planner-preference"><input type="checkbox" checked={recommend} onChange={(event) => {
              const enabled = event.target.checked;
              setRecommend(enabled);
              saveSuggestionPreference(enabled);
              if (!enabled) setSuggestions(null);
            }} />进入日程时显示排程建议</label>}
          </WindowOptions>
        </header>
        <div className="agenda-scroll" ref={rightList} inert={keepMemos} aria-busy={keepMemos}>
          {visible && memoSnapshot && <>
            {manualOrder
              ? group('待办', tasks)
              : <>{group('近期', recent)}{group('有空再做', later)}</>}
            {group('待安排', confirmed)}
            {group('随手记', notes)}
            {!tasks.length && !confirmed.length && !notes.length && <p className="agenda-empty">{arrivals > 0 ? '已归档' : '没有未排备忘'}</p>}
          </>}
        </div>
        <footer className="agenda-bottom">
          <div ref={archiveAnchor} className="agenda-archive">
            {arrivals > 0 && <span className="archive-arrival" role="status" key={arrivals} aria-label={'已归档 ' + arrivals + ' 项'}>+{arrivals}</span>}
            {archive}
          </div>
          {quickNote}
        </footer>
      </section>
      {visible && announcement && dragTarget?.key === key && <div className="agenda-hint" role="status">{announcement}</div>}
      {panel && <ScheduleDialog title={
        panel.kind === 'goal' ? '考试日期'
          : panel.kind === 'preview' ? '预览固定安排'
          : panel.kind === 'form' ? (panel.item?.kind === 'fixed' ? '编辑固定安排' : '添加日程')
          : panel.data ? '排程预览'
          : panel.intent?.kind === 'adjust' ? '调整安排'
          : panel.intent?.kind === 'course' ? '本次调课'
          : panel.intent ? (panel.intent.item?.kind === 'block' ? '编辑执行时间' : '留执行时间')
          : '排程预览'
      } busy={busy} onClose={closePanel}>
        {message?.error && feedback(message.text, true)}
        {(panel.kind === 'form' || panel.kind === 'preview') && <ScheduleForm day={day} item={panel.item}
          busy={busy} hidden={panel.kind === 'preview'} onPreview={requestPreview} onClose={closePanel} />}
        {panel.kind === 'goal' && <GoalDateForm item={panel.item} busy={busy} onSave={(date) => savePlan(panel.item, date, panel.item.done)} onClose={closePanel} />}
        {panel.kind === 'preview' && <SchedulePreview preview={panel.data} busy={busy}
          onBack={() => openPanel({ kind: 'form', item: panel.item })} onConfirm={() => confirm(panel.data)} onClose={closePanel} />}
        {panel.kind === 'plan' && panel.intent && <PlannerEditor intent={panel.intent} day={day} now={now} busy={busy}
          hidden={Boolean(panel.data)} onPreview={(input) => requestPlan(input, panel.intent)} onClose={closePanel} />}
        {panel.kind === 'plan' && panel.data && <PlannerPreview data={panel.data} day={day} busy={busy}
          onApply={() => { if (panel.data) confirmPlanning(panel.data); }}
          onBack={panel.intent ? () => openPanel({ kind: 'plan', intent: panel.intent }) : undefined} onClose={closePanel} />}
      </ScheduleDialog>}
    </section>
  );
}
// Grow a group as it approaches the viewport. Rows already visited stay mounted
// so a focused grip, an open menu or an in-flight checkoff keeps its identity.
const groupStep = 32;

function AgendaGroup({ title, entries, card, focusId, moveTo }: {
  title: string;
  entries: ScheduleItem[];
  card: (item: ScheduleItem) => ReactNode;
  focusId?: string;
  moveTo?: string;
}) {
  const [limit, setLimit] = useState(groupStep);
  const more = useRef<HTMLButtonElement>(null);
  const host = useRef<HTMLElement>(null);
  const firstNew = useRef<number | null>(null);
  const reveal = focusId || moveTo;
  const required = reveal ? entries.findIndex(item => item.id === reveal) + 1 : 0;
  const count = Math.max(limit, required);
  const remaining = entries.length - count;
  useLayoutEffect(() => {
    if (required > limit) setLimit(required);
    if (moveTo && required) {
      host.current?.querySelectorAll('li[data-memo-id]')[required - 1]?.scrollIntoView?.({block:'nearest'});
    }
    if (firstNew.current !== null) {
      const row = host.current?.querySelectorAll<HTMLElement>('li[data-memo-id]')[firstNew.current];
      firstNew.current = null;
      row?.querySelector<HTMLElement>('input:enabled, .agenda-row-name:enabled, .agenda-grip')?.focus();
    }
  }, [required, limit, moveTo]);
  useEffect(() => {
    const button = more.current;
    if (!button || remaining <= 0 || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && button.isConnected && document.activeElement !== button) {
        setLimit(current => Math.max(current, count + groupStep));
      }
    }, {root:button.closest('.agenda-scroll'), rootMargin:'220px 0px'});
    observer.observe(button);
    return () => observer.disconnect();
  }, [count, remaining]);
  return <section ref={host} className="agenda-group" aria-label={title}>
    <h3>{title}<span className="group-count" key={entries.length}>{entries.length}</span></h3>
    <ul>{entries.slice(0, count).map(card)}</ul>
    {remaining > 0 && <button ref={more} type="button" className="button subtle" onClick={() => {
      firstNew.current = count;
      setLimit(count + groupStep);
    }}>继续显示{title} · 还有 {remaining} 项</button>}
  </section>;
}
