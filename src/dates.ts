const zone = 'Asia/Shanghai';
const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
const clock = new Intl.DateTimeFormat('zh-CN', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fullDate = new Intl.DateTimeFormat('zh-CN', { timeZone: zone, month: 'long', day: 'numeric', weekday: 'long' });

export const firstScheduleDay = '2000-01-01';
export const lastScheduleDay = '2099-12-31';

export const localDay = (ms = Date.now()) => calendar.format(ms);
export const localTime = (ms: number) => clock.format(ms);
export const dayLabel = (day: string) => fullDate.format(Date.parse(day + 'T00:00:00+08:00'));
export const shiftDay = (day: string, days: number) => localDay(Date.parse(day + 'T00:00:00+08:00') + days * 86_400_000);

export function stamp(day: string, time: string) {
  return Date.parse(day + 'T' + time + ':00+08:00');
}

export function validDayInput(day: string, min = firstScheduleDay, max = lastScheduleDay) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(day) || day < min || day > max) return false;
  const ms = stamp(day, '00:00');
  return Number.isFinite(ms) && localDay(ms) === day;
}
