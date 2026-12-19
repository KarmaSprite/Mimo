import { localDay, shiftDay, stamp, validDayInput } from './dates';
import { dateFor, parseTimeReply } from './timeIntent';
import type { EventRow } from './exchange';

type Series = {kind: 'repeat'; day: string; title: string; start: string; end: string};
type Move = {kind: 'move'; day: string; title: string; to: string | null; start: string; end: string};
export type Shift = Series | Move;
const weekday = '(?:(?:这|本|下)?(?:周|星期)[一二三四五六日天]|今天|明天|后天)';
export function parseShift(raw: string, reference: string): Shift | null {
  const text = raw.normalize('NFKC').replace(/\s+/g, '').replace(/[。！!]$/, '');
  if (!text || text.length > 120 || /[?？]|可能|如果|也许|要不要|不确定|暂时|计划|考虑|建议/.test(text)) return null;
  const weekly = /^(?:以后|从现在起)?每(?:个)?(?:周|星期)([一二三四五六日天])(.+)$/.exec(text);
  if (weekly) {
    const day = dateFor('周' + weekly[1], reference);
    const match = /^((?:晚上|下午|早上|上午|中午|夜里)?[零一二三四五六七八九十两\d:点时分半]+)(?:到|至|[-–])((?:次日|第二天)?(?:晚上|下午|早上|上午|凌晨)?[零一二三四五六七八九十两\d:点时分半]+)(.+)$/.exec(weekly[2]);
    if (!day || !match || /[，,。]|取消|不用|不去|除外/.test(match[3])) return null;
    const range = parseTimeReply(match[1] + '到' + match[2], '');
    const start = range?.start ?? parseTimeReply(match[1],'')?.start;
    const end = range?.end || parseTimeReply(match[2].replace(/^(次日|第二天)/,''),'')?.start;
    if (!start || !end || start === end) return null;
    return {kind:'repeat', day, title:match[3], start, end};
  }
  const move = new RegExp('^(' + weekday + ')(不用|取消|不去)?(.+?)(?:了)?[,，]?(?:(?:改到|改为|换到|挪到)(' + weekday + ')(.*))?$').exec(text);
  if (!move || (!move[2] && !move[4]) || /[，,。]|改到|改为|换到/.test(move[3])) return null;
  const day = dateFor(move[1],reference);
  const target = move[4] && /^(周|星期)/.test(move[4]) && /^(这|本|下)/.test(move[1]) ? move[1][0] + move[4] : move[4];
  const to = target ? dateFor(target,reference) : null;
  const range = move[5] ? parseTimeReply(move[5], '') : null;
  if (!day || (target && !to) || (move[5] && !range)) return null;
  return {kind:'move',day,title:move[3],to,start:range?.start ?? '',end:range?.end ?? ''};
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
  const matches = following && target.series ? all.filter(e => e.series === target.series && e.startMs >= target.startMs && e.id) : [target];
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
