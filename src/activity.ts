import { localDay, shiftDay, stamp } from './dates';

export type Metric = 'completed' | 'recorded' | 'focusMs';
export type Day = Record<Metric, number> & { day: string };
export type Activity = { days: Day[]; pins: Record<string, string>; pinTimes?: Record<string, string> };
export type Period = '周' | '月' | '年';
export const metrics = { completed: '完成', recorded: '记录', focusMs: '专注' };
export const emptyDay = { completed: 0, recorded: 0, focusMs: 0 };

export function duration(ms: number) {
  if (ms > 0 && ms < 60_000) return '不足 1 分钟';
  const mins = Math.floor(ms / 60_000);
  return mins < 60 ? mins + ' 分钟' : Math.floor(mins / 60) + ' 小时' + (mins % 60 ? ' ' + mins % 60 + ' 分钟' : '');
}
export function count(value: number, metric: Metric) {
  return metric === 'focusMs' ? duration(value) : value.toLocaleString('zh-CN') + (metric === 'completed' ? ' 项' : ' 条');
}

function monthStart(year: number, m: number) {
  return localDay(Date.UTC(year, m, 1));
}
function md(day: string) {
  return Number(day.slice(5, 7)) + '月' + Number(day.slice(8)) + '日';
}
function mondayOf(day: string) {
  return shiftDay(day, -((new Date(day).getUTCDay() + 6) % 7));
}
export function periodView(today: string, period: Period, offset: number, days: Day[], metric: Metric) {
  const [year, month] = today.split('-').map(Number);
  const weekStart = shiftDay(mondayOf(today), offset * 7);
  const monthDay = monthStart(year, month - 1 + offset);
  const start = period === '周' ? weekStart : period === '月' ? monthDay : monthStart(year + offset, 0);
  const label = period === '周' ? (start.slice(0, 4) !== today.slice(0, 4) ? start.slice(0, 4) + '年' : '') +
    md(start) + ' – ' + md(shiftDay(start, 6)) : period === '月' ? start.slice(0, 4) + '年' + Number(start.slice(5, 7)) + '月' : start.slice(0, 4) + '年';
  const bins = new Map<string, number>();
  for (const day of days) {
    const key = period === '年' ? day.day.slice(0, 7) : day.day;
    bins.set(key, (bins.get(key) ?? 0) + day[metric]);
  }
  const size = period === '周' ? 7 : period === '年' ? 12 :
    (stamp(monthStart(year, month + offset), '00:00') - stamp(start, '00:00')) / 86_400_000;
  const bars = Array.from({ length: size }, (_, i) => {
    const key = period === '年' ? monthStart(year + offset, i).slice(0, 7) : shiftDay(start, i);
    const currentDate = Number(today.slice(8));
    const nearToday = today.startsWith(start.slice(0, 7)) && Math.abs(i + 1 - currentDate) === 1;
    const tick = (i === 0 || (i + 1) % 5 === 0) && !nearToday;
    const name = period === '周' ? '一二三四五六日'[i] : period === '月' && key !== today && !tick ? '' : String(i + 1);
    return { key, name, value: bins.get(key) ?? 0, date: period === '年' ? (i + 1) + '月' : md(key),
      current: today.startsWith(key), future: key > today };
  });
  return { label, bars, sum: bars.reduce((n, b) => n + b.value, 0), start };
}

export type Series = 'done' | 'daily' | 'record' | 'focus' | 'dawn' | 'night' | 'return' | 'weekly';
export type Pin = { code: string; series: Series; name: string; goal: number; rule: string; tier: number };
export const families = { done: '足迹', daily: '节奏', record: '灵感', focus: '专注', dawn: '时光', night: '时光', return: '时光', weekly: '每周' };

function series(kind: Series, goals: number[], names: string[], describe: (goal: number) => string): Pin[] {
  return goals.map((goal, tier) => ({ name: names[tier], code: kind + '-' + goal, series: kind, tier, goal, rule: describe(goal) }));
}
export const pins: Pin[] = [
  ...series('done', [1, 10, 50, 100, 500, 1000], ['第一步', '十步成径', '沿途', '百步', '远山', '千里'], n => '累计勾选完成 ' + n + ' 项待办'),
  ...series('daily', [3, 5, 10, 20], ['三拍', '轻快', '协奏', '交响'], n => '一天内勾选完成 ' + n + ' 项待办'),
  ...series('focus', [1, 10, 50, 100, 500], ['一小时', '入静', '深潜', '心流', '星海'], n => '累计专注 ' + n + ' 小时'),
  ...series('record', [10, 50, 100, 500], ['拾句', '随笔', '成册', '书架'], n => '累计新建 ' + n + ' 条记录'),
  { code: 'dawn', series: 'dawn', name: '晨光', rule: '在清晨 5 点至 9 点前完成当天第一项待办', goal: 1, tier: 0 },
  { code: 'night', series: 'night', name: '晚星', rule: '在晚上 9 点至午夜前完成一项待办', goal: 1, tier: 0 },
  { code: 'return', series: 'return', name: '重逢', rule: '完成一项记下已满 7 天的待办', goal: 1, tier: 0 },
  { code: 'week-done', series: 'weekly', name: '五日有成', rule: '一周内有 5 天完成了待办', goal: 5, tier: 0 },
  { code: 'week-focus', series: 'weekly', name: '静心三日', rule: '一周内有 3 天各专注满 25 分钟', goal: 3, tier: 1 },
  { code: 'week-record', series: 'weekly', name: '拾光成篇', rule: '一周内有 5 天留下了新记录', goal: 5, tier: 2 },
];

export const collections = [...new Set(Object.values(families))].map(name => ({
  name, pages: pins.filter(pin => families[pin.series] === name),
}));

export type Win = { day: string; minute?: string; monday?: string };
export function pinHistory(data: Activity) {
  const history = new Map(pins.map(pin => [pin.code, [] as Win[]]));
  for (const [key, day] of Object.entries(data.pins)) {
    const [code, monday] = key.split('@');
    history.get(code)?.push({ day, monday, minute: data.pinTimes?.[key] });
  }
  for (const wins of history.values()) wins.sort((a, b) => b.day.localeCompare(a.day));
  return history;
}

export function weekProgress(pin: Pin, today: string, days: Day[], wins: Win[]) {
  const monday = mondayOf(today);
  const achieved = wins.some(w => w.monday === monday);
  const tally = days.filter(d => d.day >= monday && d.day <= today &&
    (pin.code === 'week-done' ? d.completed > 0 : pin.code === 'week-focus' ?
      d.focusMs >= 25 * 60_000 : d.recorded > 0)).length;
  return { achieved, tally: achieved ? pin.goal : Math.min(pin.goal, tally) };
}

export function milestone(pin: Pin, days: Day[], today: string) {
  const active = days.filter(d => d.day <= today);
  const tally = (key: Metric) => active.reduce((n, d) => n + d[key], 0);
  switch (pin.series) {
    case 'done': return { left: pin.goal - tally('completed'), unit: '项待办' };
    case 'daily': return { left: pin.goal - (active.find(d => d.day === today)?.completed ?? 0), unit: '项待办' };
    case 'record': return { left: pin.goal - tally('recorded'), unit: '条记录' };
    case 'focus': return { left: Math.ceil((pin.goal * 3600000 - tally('focusMs')) / 60000), unit: '分钟专注' };
    default: return null;
  }
}

export function recap(days: Day[], today: string, offset: number) {
  const start = shiftDay(mondayOf(today), offset * 7);
  const end = shiftDay(start, 6);
  const week = days.filter(d => d.day >= start && d.day <= end && d.day <= today);
  const totals = week.reduce((a, d) => ({
    completed: a.completed + d.completed, recorded: a.recorded + d.recorded, focusMs: a.focusMs + d.focusMs,
    days: a.days + Number(!!(d.completed || d.recorded || d.focusMs)),
  }), { ...emptyDay, days: 0 });
  return { ...totals, start, end };
}
