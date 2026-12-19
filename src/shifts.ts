import { localDay, shiftDay, stamp, validDayInput } from './dates';
import { dateFor, isValidDay, parseTimeReply, relativeChange, timeAnswer } from './timeIntent';
import type { EventRow } from './exchange';

type Series = {kind: 'repeat'; day: string; title: string; start: string; end: string};
type Move = {kind: 'move'; day: string; title: string; to: string | null; start: string; end: string; question?: string};
export type Shift = Series | Move;
const weekday = '(?:(?:这|本|下下|下)?(?:周|星期|礼拜)[一二三四五六日天1-7]|今天|明天|后天|大后天|(?:[0-9]{4}年)?[0-9]{1,2}月[0-9]{1,2}[日号])';
export function parseShift(raw: string, reference: string): Shift | null {
  const text = raw.normalize('NFKC').replace(/\s+/g, '').replace(/[。！!]$/, '');
  if (!text || text.length > 120 || /[?？]|可能|如果|也许|要不要|不确定|暂时|计划|考虑|建议|别改|不要|不改|不取消|不一定|不想|不用改|不用取消|还是算了|或者/.test(text)) return null;
  const weekly = /^(?:以后|从现在起)?每(?:个)?(?:周|星期)([一二三四五六日天])(.+)$/.exec(text);
  if (weekly) {
    const day = dateFor('周' + weekly[1], reference);
    const match = /^((?:晚上|下午|早上|上午|中午|夜里)?[零一二三四五六七八九十两\d:点时分半]+)(?:到|至|[-–])((?:次日|第二天)?(?:晚上|下午|早上|上午|凌晨)?[零一二三四五六七八九十两\d:点时分半]+)(.+)$/.exec(weekly[2]);
    if (!day || !isValidDay(day) || !match || /[，,。]|取消|不用|不去|除外|不再|不上|不值|不参加/.test(match[3])) return null;
    const range = parseTimeReply(match[1] + '到' + match[2], '');
    const start = range?.start ?? parseTimeReply(match[1],'')?.start;
    const end = range?.end || parseTimeReply(match[2].replace(/^(次日|第二天)/,''),'')?.start;
    if (!start || !end || start === end) return null;
    return {kind:'repeat', day, title:match[3], start, end};
  }
  const source = new RegExp('^(' + weekday + ')(不用|取消|不去)?(.+)$').exec(text);
  if (!source) return null;
  const day = dateFor(source[1], reference);
  const relative = /^(.+?)((?:再)?(?:推迟|延后|往后挪|往后移|提前|往前挪|往前移|持续|时长改成|时长改为).+)$/.exec(source[3]);
  if (relative && relativeChange(relative[2])) {
    if (!day || !isValidDay(day) || source[2] || /[,。]|改|取消|不|别|算了|或|可能|推迟|提前/.test(relative[1])) return null;
    return { kind: 'move', day, to: day, title: relative[1], start:'', end:'', question:relative[2] };
  }
  const parts = source[3].split(/(?:改到|改为|改成|换到|挪到|推迟到|提前到|调到)/);
  const title = parts[0].replace(/,?$/, '').replace(/了$/, '');
  if (!day || !isValidDay(day) || !title || /[,。]|改|取消|换到|挪到|推迟|提前|也不|不用|算了|不去/.test(title)) return null;
  const base = { kind: 'move' as const, day, title, start: '', end: '' };
  if (parts.length === 1) return source[2] ? { ...base, to: null } : null;
  if (parts.length !== 2 || !parts[1]) return null;
  const date = new RegExp('^(' + weekday + ')').exec(parts[1])?.[0] ?? '';
  const prefix = /^(这|本|下下|下)/.exec(source[1])?.[0];
  const target = prefix && /^(周|星期|礼拜)/.test(date) ? prefix + date : date;
  const to = target ? dateFor(target, reference) : day;
  if (!to || !isValidDay(to)) return null;
  const time = parts[1].slice(date.length).replace(/^,/, '');
  if (!time) return { ...base, to };
  const parsed = timeAnswer(time, reference, { day: to, period: '', range: null });
  if (parsed.day !== to && (date || !/^明[早晚]/.test(time))) return null;
  if (parsed.options || parsed.partial) return { ...base, to, question: time };
  return parsed.range ? { ...base, to: parsed.day, ...parsed.range } : null;
}

export function repeatRows(intent: Series, count: number, reminderMin: number | null) {
  return Array.from({length: count}, (_, i) => {
    const day = shiftDay(intent.day, i*7);
    const until = shiftDay(day, Number(intent.end < intent.start));
    if (!validDayInput(until)) throw Error('超出可安排的日期范围。');
    return { title:intent.title, startMs: stamp(day,intent.start), endMs: stamp(until,intent.end), reminderMin, place:null, series:'repeat' };
  });
}
export function moveRows(intent: Move, target: EventRow, all: EventRow[], following: boolean) {
  if (intent.question) throw Error('请先确认改到几点。');
  const matches = following && target.series ? all.filter(e => e.series === target.series && e.startMs >= target.startMs && e.id) : [target];
  if (matches.some(e => e.masked || e.readonly)) throw Error('后续有不可修改的安排，请只改这一次。');
  return matches.map(e => {
    if (!intent.to) return { ...e, cancel:true };
    const delta = stamp(intent.to,'00:00') - stamp(intent.day,'00:00');
    const date = localDay(e.startMs + delta);
    const startMs = intent.start ? stamp(date,intent.start) : e.startMs + delta;
    const endMs = intent.end ? stamp(shiftDay(date,Number(intent.end < intent.start)),intent.end)
      : e.endMs == null ? null : startMs + (e.endMs - e.startMs);
    if (!validDayInput(date) || (endMs != null && !validDayInput(localDay(endMs)))) throw Error('超出可安排的日期范围。');
    return { ...e, startMs, endMs };
  });
}
