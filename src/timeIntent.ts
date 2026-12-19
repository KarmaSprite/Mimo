import { firstScheduleDay, lastScheduleDay, localDay, shiftDay, stamp } from './ScheduleEditor';
import { localTime } from './dates';
import type { Memo } from './memos';

export interface TimeRange {
  start: string;
  end: string;
  nextDay?: true;
}

type Intent =
  | { kind: 'note' }
  | { kind: 'task'; day: string | null; dueMs: number | null }
  | { kind: 'work'; day: string; period: string; title: string; range: TimeRange | null; ambiguous?: string };

const relativeDays: Record<string, number> = {
  今天: 0, 今日: 0, 今晚: 0, 今早: 0, 明天: 1, 明日: 1, 明晚: 1, 明早: 1, 后天: 2, 大后天: 3,
};
const datePattern = /大后天|今天|今日|今晚|今早|明天|明日|明晚|明早|后天|(?:下下|下|本|这)?(?:周|星期|礼拜)[一二三四五六日天1-7]|\d{4}-\d{1,2}-\d{1,2}|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]/g;
const partPattern = /凌晨|清晨|早上|上午|中午|下午|傍晚|晚上|夜里|夜间|[早晚](?!班)/;
const pm = /下午|傍晚|晚上|夜里|夜间|晚/;
const fixed = /上班|值班|夜班|早班|晚班|加班|排班|出勤|兼职|上课|开会|例会|组会|会议|面试|答辩|考试|培训|复诊|看牙|出诊|演出|彩排|聚餐|约会/;
const action = /^(?:请|帮我|提醒我|记得|需要|别忘了?|记一下|尽快|必须|务必|计划|打算|有空|有时间|想要|要|得|去|再|先|前|之前|完成|把|给|给我)*(?:买|购买|采购|取|拿快递|带|寄|还|交|提交|上交|缴|办|约|预约|复习|预习|练习|学习|整理|打扫|洗|换|修|联系|回复|回电|检查|写|报名|打印|打电话|发|做|跑步|锻炼|打卡|看|读|开|准备|完成|更新|修改|设计|清理|处理|订|去|收|付|下载|安装|上传|签|申请|归还|补)/;
const noAction = /^(?:突然|忽然|刚刚|刚才)?(?:想到|想起一个|有个想法|有个灵感)|不(?:确定|知道|方便|去了)|没(?:有)?(?:安排|打算|上班|开会|课)|不(?:想|用|必|去|需要|再|要|打算|上|加|开|值|参加)|无需|取消|算了|停课|放假|请假|改期|改到|改为|推迟|延期|昨天|上周|上星期|已经|完了|好了|结束了|[?？]|^(?:灵感|想法|随手记|备忘录|笔记|记录一下|如果|假如|可能|也许|听说|听说过|每周|每星期|每个|有空再想)/;

export function dateFor(value: string, reference: string) {
  if (Object.hasOwn(relativeDays, value)) return shiftDay(reference, relativeDays[value]);
  const week = /^(下下|下|本|这)?(?:周|星期|礼拜)(.)$/.exec(value);
  if (week) {
    const today = new Date(reference + 'T00:00:00Z').getUTCDay() || 7;
    const target = Number(week[2]) || '一二三四五六日'.indexOf(week[2].replace('天', '日')) + 1;
    const delta = target - today;
    const shift = week[1] === '下下' ? 14 : week[1] === '下' || (!week[1] && delta < 0) ? 7 : 0;
    return shiftDay(reference, delta + shift);
  }
  const parts = value.match(/\d+/g)!;
  // A December note about January usually means the upcoming month.
  const year = parts.length === 3 ? parts.shift()
    : String(Number(reference.slice(0, 4)) + Number(reference.slice(5, 7) === '12' && Number(parts[0]) === 1));
  const day = [year, ...parts.map((n) => n.padStart(2, '0'))].join('-');
  return isValidDay(day) ? day : null;
}

export function isValidDay(day: string) {
  const ms = stamp(day, '00:00');
  return day >= firstScheduleDay && day <= lastScheduleDay && Number.isFinite(ms) && localDay(ms) === day;
}

function numberOf(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  const digits = value.replaceAll('两', '二').replaceAll('〇', '零');
  const digit = (s: string) => '零一二三四五六七八九'.indexOf(s);
  const ten = /^([一二三四五]?)十([一二三四五六七八九]?)$/.exec(digits);
  if (ten) return (ten[1] ? digit(ten[1]) : 1) * 10 + digit(ten[2]);
  if (/^零[一二三四五六七八九]$/.test(digits)) return digit(digits[1]);
  return digits.length === 1 ? digit(digits) : -1;
}

const clock = /(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})(?::(\d{2})|[点时](?:(半|一刻|三刻)|(\d{1,2}|[零〇一二三四五六七八九十]{1,3})分?)?整?)/;
const separator = /(?:到|至|[-–—~～])/;
const rangePattern = new RegExp(clock.source + '(?:' + separator.source + '(?:次日|第二天)?(?:' + partPattern.source + ')?' + clock.source + ')?');
const clean = (s: string) => s.normalize('NFKC').replace(/\s/g, '');

function readClock(value: string, context: string) {
  const part = value.match(partPattern)?.[0] ?? '';
  const bare = value.slice(part.length);
  // A short reply to “几点上班？” can omit 点. The period rule below still
  // rejects ambiguous hours, and a literal 06:00 stays a morning correction.
  const normalized = /^\d{1,2}$/.test(bare) ? bare + '点' : bare;
  const match = normalized.match(clock);
  if (match?.[0] !== normalized) return null;
  let hour = numberOf(match[1]);
  const minute = match[3] ? (match[3] === '半' ? 30 : match[3] === '一刻' ? 15 : 45)
    : numberOf(match[2] || match[4] || '0');
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  // Respect a 24-hour answer such as 06:30 even when the original note says 晚上.
  const period = part || (match[2] && /^0\d/.test(match[1]) ? '' : context);
  if (period === '凌晨' && hour === 12) hour = 0;
  else if (period === '中午' && hour === 1) hour = 13;
  else if (pm.test(period) && hour > 0 && hour < 12) hour += 12;
  else if ((part && /早|上午|凌晨/.test(part) && hour > 12) || (pm.test(period) && hour === 12)) return null;
  else if (!period && !match[2] && hour > 0 && hour <= 12) return null;
  return { time: [hour, minute].map((n) => String(n).padStart(2, '0')).join(':'), period };
}

export function parseTimeReply(value: string, context = ''): TimeRange | null {
  const reply = clean(value).replace(/^从/, '').replace(/[。！!，,]$/, '');
  // Accept explicitly paired shift times, never join two unrelated clock readings.
  const shift = /^(.+?)上班,?(.+?)下班$/.exec(reply);
  const parts = shift ? [shift[1], shift[2]] : reply.replace(/,(?=到|至)/, '').split(separator);
  if (parts.length > 2) return null;
  const start = readClock(parts[0], context);
  if (!start) return null;
  if (parts.length === 1) return { start: start.time, end: '' };
  if (/^(次日|第二天)/.test(parts[1])) {
    const end = readClock(parts[1].replace(/^(次日|第二天)/, ''), '');
    if (!end || end.time >= start.time) return null;
    return { start: start.time, end: end.time, nextDay: true };
  }
  const end = readClock(parts[1], start.period || (start.time >= '13:00' ? '下午' : ''));
  return end && end.time > start.time ? { start: start.time, end: end.time } : null;
}

export function memoReference(memo: Memo) {
  return memo.reference && isValidDay(memo.reference) ? memo.reference : localDay(memo.updatedMs || Date.now());
}

export type TimeDraft = { day: string; period: string; range: TimeRange | null };
export type TimeAnswer = TimeDraft & { options?: TimeRange[]; hint?: string; partial?: boolean };

export function rangeText(range: TimeRange) {
  return range.start + (range.end ? (range.nextDay ? '–次日 ' : '–') + range.end : '');
}

// Only complete, bounded amounts are accepted. A bare number still means a clock reply.
function durationMinutes(text: string) {
  if (text === '半小时' || text === '半个小时') return 30;
  if (text === '一刻钟') return 15;
  if (text === '三刻钟') return 45;
  const m = /^([零〇一二两三四五六七八九十\d]{1,3})(分钟|分|个半小时|个?小时半|个?小时|天)$/.exec(text);
  if (!m) return 0;
  const n = numberOf(m[1]);
  if (n <= 0) return 0;
  if (m[2] === '天') return n <= 31 ? n * 1440 : 0;
  const minutes = m[2].startsWith('分') ? n : n * 60 + (m[2].includes('半') ? 30 : 0);
  return minutes < 1440 ? minutes : 0;
}

export function relativeChange(input: string) {
  const match = /^(?:再)?(推迟|延后|往后挪|往后移|提前|往前挪|往前移|持续|时长改成|时长改为)(.+)$/.exec(input);
  if (!match) return null;
  const amount = durationMinutes(match[2]);
  const duration = /^(持续|时长)/.test(match[1]);
  if (!amount || (duration && amount >= 1440)) return null;
  return { duration, minutes: /^(提前|往前)/.test(match[1]) ? -amount : amount };
}

function adjustTime(change: NonNullable<ReturnType<typeof relativeChange>>, draft: TimeDraft): TimeAnswer {
  const invalid = (hint: string) => ({ ...draft, range: null, hint });
  const range = draft.range;
  if (!range?.start || !isValidDay(draft.day)) return invalid('先告诉我几点开始');
  const original = stamp(draft.day, range.start);
  const amount = change.minutes * 60_000;
  const start = original + (change.duration ? 0 : amount);
  const end = change.duration ? original + amount : range.end
    ? stamp(range.nextDay ? shiftDay(draft.day, 1) : draft.day, range.end) + amount : null;
  if (!Number.isFinite(start) || (end !== null && (!Number.isFinite(end) || end <= start || end - start >= 86_400_000)))
    return invalid('请核对起止时间');
  const day = localDay(start);
  if (!isValidDay(day) || (end !== null && !isValidDay(localDay(end)))) return invalid('请核对日期');
  const next: TimeRange = { start: localTime(start), end: end === null ? '' : localTime(end) };
  if (end !== null && localDay(end) !== day) next.nextDay = true;
  return { day, period: next.start >= '13:00' ? '晚上' : '上午', range: next };
}

// A turn is just a preview. Only the user can advance its context or commit a schedule.
export function timeAnswer(raw: string, reference: string, draft: TimeDraft, keepExisting = false): TimeAnswer {
  const input = clean(raw).replace(/[。!]$/, '');
  if (!raw.trim()) return { day: draft.day, period: draft.period, range: draft.range };
  if (!input) return { ...draft, range: null, hint: '请补充时间' };
  const invalid = (hint: string): TimeAnswer => ({ ...draft, range: null, hint });
  const body = input.replace(/^(?:还是|改成|换到|改到|改为|改在|就定在|定在|改一下|挪到|推迟到|提前到|改回|换成|再改到),?/, '');
  const dates = body.match(datePattern) ?? [];
  if (dates.length > 1 || /或|左右|大概|不确定|也许|可能|[?？]/.test(body)) return invalid('请只选一个确定的时间');
  const change = relativeChange(body);
  if (change) return adjustTime(change, draft);
  if (noAction.test(body) || /别改|不要|不对|待定|没定|算了|取消/.test(body)) return invalid('保留原文，稍后再定');
  const day = dates[0] ? dateFor(dates[0], reference) : draft.day;
  if (!day || !isValidDay(day)) return invalid('请核对日期');
  const rest = body.replace(datePattern, '').replace(/^,|,$/g, '');
  const implicit = /[今明]早/.test(body) ? '早上' : /[今明]晚/.test(body) ? '晚上' : '';
  const explicit = rest.match(partPattern)?.[0];
  if ((!rest && dates.length) || (explicit && rest === explicit)) {
    const period = explicit || implicit || draft.period;
    const range = explicit || implicit ? null : draft.range;
    if (!explicit && !implicit && keepExisting && !range) return { day, period, range };
    return { day, period, range, partial: !range, hint: range ? undefined : '再补一个开始时间' };
  }
  const until = /^(?:到|至|结束于|结束时间|下班时间)/.exec(rest);
  if (until) {
    if (!draft.range) return invalid('先告诉我几点开始');
    const start = draft.range.start;
    const tail = rest.slice(until[0].length);
    if (/^(次日|第二天)/.test(tail)) {
      const range = parseTimeReply(start + '到' + tail);
      return range && isValidDay(shiftDay(day, 1)) ? {day, period: draft.period, range}
        : invalid('请写明次日的结束时间，例如次日凌晨两点');
    }
    const end = parseTimeReply(tail, start >= '13:00' ? '晚上' : '上午');
    if (!end || end.end || end.start <= start) return invalid('请填写更晚的结束时间');
    return { day, period: draft.period, range: { start, end: end.start } };
  }
  const period = implicit || draft.period;
  const range = parseTimeReply(rest, period);
  if (range?.nextDay && !isValidDay(shiftDay(day, 1))) return invalid('请核对结束日期');
  if (range) return { day, period: range.start >= '13:00' ? '晚上' : '上午', range };
  if (!period && !explicit && !rest.includes(':') && !/^(?:十二|12)点/.test(rest)) {
    const options = [parseTimeReply(rest, '上午'), parseTimeReply(rest, '晚上')];
    const [am, pm] = options;
    if (am && pm && am.start !== pm.start) return { day, period, range: null, options: [am, pm], hint: '你指的是哪个时间？' };
  }
  return invalid('请写明时间，例如晚上六点');
}

export function memoIntent(memo: Memo): Intent {
  const note = { kind: 'note' } as const;
  const text = clean(memo.plain.trim() || memo.title);
  if (!text || text.length > 200 || noAction.test(text) || /别提前|不提前|别延后|不延后|不往[前后]|别往[前后]/.test(text)) return note;
  const dates = text.match(datePattern) ?? [];
  if (dates.length > 1) return note;
  const reference = memoReference(memo);
  const day = dates[0] ? dateFor(dates[0], reference) : null;
  if (dates.length && (!day || !isValidDay(day))) return note;
  // A vague week is useful context in the original text, never invent a day for it.
  const body = text.replace(datePattern, '').replace(/^(?:(?:这|本|下下|下)(?:星期|礼拜|周)(?:末|内)?|周末)(?=.+)/, '');
  const period = body.match(partPattern)?.[0] || (/[今明]晚|晚班|夜班/.test(text) ? '晚上' : /[今明]早|早班/.test(text) ? '早上' : '');
  if (day && body.includes('上班') && /下班[。!,]?$/.test(body)) {
    const pair = parseTimeReply(body, period);
    if (pair) return { kind: 'work', day, period, title: '上班', range: pair };
  }
  const time = body.match(rangePattern)?.[0];
  // Never prefill just the first hour if the note contains another, unpaired time.
  const remainder = body.replace(time || '', '');
  const range = time && !clock.test(remainder) ? parseTimeReply(time, period) : null;
  const subject = remainder.replace(partPattern, '').replace(/^[，,:。]+|[，,:。!]+$/g, '');
  const deadline = /截止|之前|前(?:要|得|完成|交|提交|缴|报名)|最晚/.test(text);
  if (day && !deadline && !/不一定|说不定|也许|大概|可能|要不要|是否|或许|想法|灵感|创意/.test(text) && fixed.test(subject) && !/准备|资料|笔记|总结|报名|申请|买|写|复习|通知|记录|取消|安排表|[，,;。]/.test(subject)) {
    const title = subject.replace(/^(?:提醒我|记得|明天|要|得|需要|去|参加)+/, '') || subject;
    if (time && !range && !period && !clock.test(remainder) && !/或|大约|左右/.test(text)
      && timeAnswer(time, reference, {day, period, range:null}).options) {
      return { kind: 'work', day, period, title, range, ambiguous: time };
    }
    return { kind: 'work', day, period, title, range };
  }
  if (action.test(subject) || deadline || fixed.test(subject) || /(?:要|得|需要|记得|别忘了?)(?:去)?(?:买|取|交|提交|完成|还|发|收)/.test(subject)) {
    return { kind: 'task', day, dueMs: day && range ? stamp(day, range.start) : null };
  }
  return note;
}
