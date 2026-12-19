import { invoke } from '@tauri-apps/api/core';
import { localDay, localTime, shiftDay, stamp, validDayInput } from './dates';

export type EventRow = {
  title: string; startMs: number; endMs: number | null; place: string | null; reminderMin: number | null;
  id?: string | null; rev?: number | null; series?: string | null; cancel?: boolean; readonly?: boolean; masked?: boolean;
};
export type NoteRow = ['task' | 'note', string];
export type Catalog = { version: number; events: EventRow[]; notes: [string, ...NoteRow][] };
export type Bundle = { events: EventRow[]; notes: NoteRow[] };
export const catalog = (includeNotes = false) => invoke<Catalog>('exchange_catalog', { includeNotes });
export const applyBundle = (version: number, bundle: Bundle) => invoke<string>('exchange_apply', { version, events: bundle.events, notes: bundle.notes });
export const undoBundle = (token: string) => invoke<void>('exchange_undo', {token});
export function label(e: EventRow) {
  const start = localDay(e.startMs);
  const end = e.endMs && localDay(e.endMs);
  return start.slice(5) + ' ' + localTime(e.startMs) + (e.endMs ? '–' + (start === end ? '' : end === shiftDay(start,1) ? '次日 ' : String(end).slice(5) + ' ') + localTime(e.endMs) : '') +
    '　' + e.title + (e.place ? ' · ' + e.place : '');
}

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('文件内容或版本有误，请选择 Mimo 导出的日程文件。');
}
function title(value: unknown, max = 200): string {
  check(typeof value === 'string' && value.trim() && Array.from(value).length <= max && !value.includes('\0'));
  return value.trim();
}
function dateTime(day: string, time: string) {
  check(validDayInput(day) && typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time));
  return stamp(day, time);
}
export function parseBundle(raw: string, today = localDay()): Bundle {
  check(new TextEncoder().encode(raw).length <= 4_000_000);
  let v;
  try { v = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { throw Error('文件无法解析，请使用完整的日程文件。'); }
  check(v?.format === 'mimo.schedule' && v.version === 1 && Array.isArray(v.events) && Array.isArray(v.notes) &&
    v.events.length + v.notes.length > 0 && v.events.length + v.notes.length <= 3000);
  const events = v.events.map((e: Record<string, unknown>) => {
    check(e && typeof e === 'object' && (e.offset === undefined) !== (e.day === undefined));
    if (e.offset !== undefined) check(Number.isInteger(e.offset) && Math.abs(Number(e.offset)) <= 366);
    const day = e.offset !== undefined ? shiftDay(today, Number(e.offset)) : String(e.day);
    const startMs = dateTime(day, e.start as string);
    check(typeof (e.day ?? day) === 'string' && (e.endDay === undefined || typeof e.endDay === 'string'));
    const endMs = e.end == null ? null : dateTime(String(e.endDay ?? day), e.end as string);
    check(endMs === null ? !e.endDay : endMs > startMs);
    const reminderMin = e.reminderMin ?? null;
    check(reminderMin === null || typeof reminderMin === 'number' && Number.isInteger(reminderMin) && reminderMin >= 0 && reminderMin <= 1440);
    check(Object.keys(e).every(k => ['offset','day','title','start','end','endDay','place','reminderMin','series'].includes(k)));
    return { title: title(e.title), startMs, endMs, place: e.place == null ? null : title(e.place),
      reminderMin, series: e.series == null ? null : title(e.series, 32) };
  });
  const notes = v.notes.map((n: unknown) => {
    check(Array.isArray(n) && n.length === 2 && ['note','task'].includes(n[0]));
    return [n[0], title(n[1], 2000)];
  });
  return {events, notes};
}

export function serializeBundle(data: Catalog, includeNotes: boolean) {
  const groups = new Map<string, string>();
  const events = data.events.filter(e => !e.masked).map(e => {
    if (e.series && !groups.has(e.series)) groups.set(e.series, 's' + groups.size);
    return { title: e.title, day: localDay(e.startMs), start: localTime(e.startMs),
      end: e.endMs ? localTime(e.endMs) : null, endDay: e.endMs ? localDay(e.endMs) : undefined,
      place: e.place, reminderMin: e.reminderMin, series: e.series ? groups.get(e.series) : undefined };
  });
  const notes = includeNotes ? data.notes.map(([,kind,plain]) => [kind,plain]) : [];
  if (!events.length && !notes.length) throw Error('还没有可导出的安排。');
  const output = JSON.stringify({format:'mimo.schedule', version:1, events, notes}, null, 2);
  parseBundle(output);
  return output;
}

const key = (e: EventRow) => JSON.stringify([e.title.trim().replace(/\s+/g,' ').toLowerCase(), e.startMs, e.endMs, e.place]);
export function prepareBundle(data: Catalog, draft: Bundle) {
  const changing = new Set(draft.events.flatMap(e => e.id ? [e.id] : []));
  const existing = data.events.filter(e => !e.id || !changing.has(e.id));
  const keys = new Set(existing.filter(e => !e.masked).map(key));
  const text = new Set(data.notes.map(n => n[2].trim()));
  const conflicts: string[] = [];
  const events: EventRow[] = [];
  for (const e of draft.events) {
    if (e.cancel) { events.push(e); continue; }
    if (keys.has(key(e))) {
      if (e.id) throw Error('目标时间已有相同安排，请先核对。');
      continue;
    }
    keys.add(key(e));
    const conflict = existing.find(b => e.startMs < (b.endMs ?? b.startMs + 1) && b.startMs < (e.endMs ?? e.startMs + 1));
    if (conflict) conflicts.push(label(e) + ' 与 ' + conflict.title + ' 重叠');
    existing.push(e);
    events.push(e);
  }
  const notes = draft.notes.filter(([,plain]) => {
    if (text.has(plain.trim())) return false;
    text.add(plain.trim());
    return true;
  });
  const skipped = draft.events.length + draft.notes.length - events.length - notes.length;
  return {events, notes, conflicts, skipped};
}
