import { useMemo, useSyncExternalStore } from 'react';
import { changeMemo, getMemo, type Memo } from './memos';
import { localDay, shiftDay, stamp } from './ScheduleEditor';
import { listSchedule, type ScheduleItem } from './schedule';

export interface AgendaIntent {
  kind: 'task' | 'note' | 'work';
  day?: string | null;
  dueMs?: number | null;
}

export function eventStripe(title: string) {
  let value = 0;
  for (const character of title.trim()) value = (value * 31 + character.charCodeAt(0)) >>> 0;
  return value % 5;
}

export function dueToday(item: ScheduleItem, today: string) {
  return !item.done && item.dueMs != null && localDay(item.dueMs) === today;
}

interface Slot {
  day: string;
  before: string | null;
  until: number;
}

interface RecordItem {
  id: string;
  intent?: AgendaIntent;
  manual?: boolean;
  slot?: Slot;
}

// Array order is the manual order inside a gap. The memo list keeps its own SQLite rank.
const storageKey = 'mimo.agenda.v1';
const changed = 'mimo:agenda-changed';

function subscribe(refresh: () => void) {
  function external(event: StorageEvent) {
    if (!event.key || event.key === storageKey) refresh();
  }
  window.addEventListener('storage', external);
  window.addEventListener(changed, refresh);
  return () => {
    window.removeEventListener('storage', external);
    window.removeEventListener(changed, refresh);
  };
}

function snapshot() {
  try { return localStorage.getItem(storageKey) ?? '[]'; }
  catch { return '[]'; }
}

function validDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const start = stamp(value, '00:00');
  return Number.isFinite(start) && localDay(start) === value;
}

function read(raw: string): RecordItem[] {
  try {
    const records = JSON.parse(raw);
    if (Array.isArray(records)) return records.filter((r) =>
      typeof r?.id === 'string'
      && (r.intent?.day == null || validDay(r.intent.day))
      && (r.intent?.dueMs == null || (Number.isSafeInteger(r.intent.dueMs) && Math.abs(r.intent.dueMs) < 8.64e15))
      && (!r.slot || (
        validDay(r.slot.day) && Number.isFinite(r.slot.until)
        && (r.slot.before === null || typeof r.slot.before === 'string')
      )));
  } catch { /* Local placement hints are optional. Always keep original memos available. */ }
  return [];
}

function save(records: RecordItem[]) {
  localStorage.setItem(storageKey, JSON.stringify(records.filter((r) => r.intent || r.slot)));
  window.dispatchEvent(new Event(changed));
}

export function setAgendaIntent(id: string, { kind, day, dueMs }: AgendaIntent, manual = false) {
  const records = read(snapshot());
  const record = records.find((entry) => entry.id === id);
  if (record?.manual && !manual) return;
  const intent = { kind, day, dueMs };
  if (!record) records.push({ id, intent, manual });
  else {
    record.intent = intent;
    record.manual = manual;
    if (kind !== 'task') delete record.slot;
  }
  save(records);
}

export function requestMemoTime(memo: Memo, day: string) {
  window.dispatchEvent(new CustomEvent('mimo:request-time', { detail: { memo, day } }));
}

export function editableMemo(item: ScheduleItem) {
  return item.kind === 'unassigned' && !!item.sourceId && item.id === 'memo:' + item.sourceId;
}

export async function currentMemo(item: ScheduleItem) {
  if (!editableMemo(item) || !item.sourceId) throw 'invalid_input';
  const memo = await getMemo(item.sourceId);
  if (memo.masked) throw 'private';
  if (memo.archived || memo.deletedMs != null || memo.id !== item.sourceId
      || memo.rev !== (item.sourceRev ?? item.rev)) throw 'stale_revision';
  return memo;
}

export function returnToMemos(item: ScheduleItem) {
  const records = read(snapshot());
  const record = records.find((r) => r.id === item.sourceId);
  if (!record?.slot) return;
  delete record.slot;
  save(records);
}

export async function complete(item: ScheduleItem) {
  const memo = await currentMemo(item);
  const result = await changeMemo(memo, 'complete');
  if (!result.archived || result.id !== memo.id) throw 'stale_revision';
}

// Archived memos disappear from the active query. Keep their position in
// the ordered hints until we know whether that gap can still be used.
export async function restoreArchived(memo: Memo) {
  const slot = read(snapshot()).find(r => r.id === memo.id)?.slot;
  let usable = !!slot && slot.until > Date.now() && slot.day >= localDay();
  if (slot && usable && slot.before !== null) {
    const { items } = await listSchedule(slot.day);
    usable = items.some(item => item.id === slot.before && !item.done &&
      item.startMs === slot.until && ['fixed', 'course', 'block'].includes(item.kind));
  }
  const restored = await changeMemo(memo, 'unarchive');
  if (slot && usable && slot.until > Date.now()) return { restored, day: slot.day };
  if (slot) {
    const records = read(snapshot());
    const record = records.find(r => r.id === memo.id);
    // A newer placement from another window wins.
    if (record?.slot && record.slot.before === slot.before && record.slot.until === slot.until) {
      delete record.slot;
      try { save(records); } catch { return { restored, day: null, warning: true }; }
    }
  }
  return { restored, day: null };
}

export function placeInGap(item: ScheduleItem, day: string, next: ScheduleItem | null, insertBefore?: string) {
  if (!editableMemo(item) || !item.sourceId) throw 'invalid_input';
  const records = read(snapshot());
  const prior = records.find((r) => r.id === item.sourceId);
  const rest = records.filter((r) => r !== prior);
  const slot = { day, before: next?.id ?? null, until: next?.startMs ?? stamp(shiftDay(day, 1), '00:00') };
  const index = rest.findIndex((r) => 'memo:' + r.id === insertBefore);
  const task = item.bucket === 'note'
    ? { intent: { kind: 'task' as const, dueMs: item.dueMs }, manual: true } : prior;
  rest.splice(index < 0 ? rest.length : index, 0, { ...task, id: item.sourceId, slot });
  save(rest);
}

export function projectAgenda(items: ScheduleItem[], day: string, now: number, raw = snapshot()) {
  const records = read(raw);
  const metadata = new Map(records.map((r) => [r.id, r]));
  const eventTimes = new Map(items.filter((item) => item.startMs != null
    && ['fixed', 'block', 'course'].includes(item.kind)).map((item) => [item.id, item.startMs!]));
  const taken = new Set(items.filter((i) => i.kind === 'block').map((i) => i.parentId));
  const linked = new Set(items.filter((i) => i.kind === 'fixed').map((i) => i.sourceId));
  const groups = new Map<string | null, ScheduleItem[]>();
  const placed = new Map<string, ScheduleItem>();
  const pending: ScheduleItem[] = [];
  // Recover missed tasks by lesson time, keeping the user's order inside each gap.
  const missed = new Map<string, { task: ScheduleItem; boundary: number }>();
  const notes: ScheduleItem[] = [];
  const work: ScheduleItem[] = [];
  const today = localDay(now);
  for (const item of items) {
    if (!editableMemo(item) || !item.sourceId || taken.has(item.id) || linked.has(item.sourceId)) continue;
    const { intent, slot, manual } = metadata.get(item.sourceId) ?? {};
    // Broad text parsing must not erase a more precise classification from the store.
    const keepCategory = !manual && intent?.kind !== 'work' && (item.bucket === 'later' || item.bucket === 'goal');
    const kind = keepCategory ? 'task' : intent?.kind ?? (item.bucket === 'note' ? 'note' : 'task');
    const dueMs = intent?.dueMs ?? item.dueMs;
    if (kind === 'note') {
      notes.push({ ...item, bucket: 'note', dueMs });
      continue;
    }
    if (kind === 'work' && intent?.day) {
      if (intent.day === day) work.push({ ...item, dueMs });
      continue;
    }
    const task = { ...item, dueMs, taskDay: intent?.day, bucket: intent && !keepCategory ? 'action' as const : item.bucket };
    if (!slot) {
      pending.push(task);
      continue;
    }
    // If the anchor disappeared, recover the task in the memo list.
    if (slot.day === day && slot.before !== null && !eventTimes.has(slot.before)) {
      pending.push(task);
      continue;
    }
    const boundary = slot.day === day && slot.before ? eventTimes.get(slot.before) ?? slot.until : slot.until;
    const expired = now >= boundary;
    if (slot.day === day) placed.set(item.sourceId, { ...task, missed: expired });
    if (expired) {
      if (slot.day === today) missed.set(item.sourceId, { task: { ...task, missed: true }, boundary });
      else pending.push(task);
    }
  }
  for (const { id, slot } of records) {
    const item = placed.get(id);
    if (!item || !slot) continue;
    const group = groups.get(slot.before) ?? [];
    group.push(item);
    groups.set(slot.before, group);
  }
  const returned = records.flatMap(({ id }) => {
    const entry = missed.get(id);
    if (!entry) return [];
    missed.delete(id);
    return [entry];
  }).sort((a, b) => a.boundary - b.boundary);
  const tasks = [...returned.map(({ task }) => task), ...pending];
  const loose = tasks.filter((item) => !item.done && item.bucket !== 'goal'
    && (metadata.get(item.sourceId ?? '')?.slot?.day ?? today) >= today
    && (!item.missed || day === today) && (!item.taskDay || item.taskDay <= day || item.missed));
  return { before: (eventId: string | null) => groups.get(eventId) ?? [], loose, tasks, notes, work, complete };
}

// Only the desktop widget can omit plain notes. A locally promoted note
// must reappear even when the database still classifies it as a note.
export function useWidgetTaskIds() {
  const raw = useSyncExternalStore(subscribe, snapshot);
  return useMemo(() => read(raw).filter(r => r.intent?.kind === 'task').map(r => r.id), [raw]);
}

export function useAgenda(items: ScheduleItem[], day: string, now: number) {
  const raw = useSyncExternalStore(subscribe, snapshot);
  return useMemo(() => projectAgenda(items, day, now, raw), [items, day, now, raw]);
}
