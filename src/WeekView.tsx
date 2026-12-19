import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { listSchedule, type ScheduleItem } from './schedule';
import { dayLabel, localTime, shiftDay, stamp, validDayInput } from './dates';
import { ScheduleDialog } from './ScheduleEditor';
import './week.css';

export function dayGaps(day: string, events: ScheduleItem[]) {
  let cursor = stamp(day, '08:00');
  const end = stamp(day, '22:00');
  const free: string[] = [];
  function gap(to: number) {
    if (to - cursor >= 30 * 60000) free.push(localTime(cursor) + '–' + localTime(to));
  }
  for (const item of [...events].sort((a,b) => (a.startMs ?? 0) - (b.startMs ?? 0))) {
    if (item.startMs == null) continue;
    gap(Math.min(end, item.startMs));
    cursor = Math.max(cursor, item.endMs ?? item.startMs);
    if (cursor >= end) return free;
  }
  gap(end);
  return free;
}

export function WeekView({ day, today, pick, close }: {
  day: string; today: string; pick: (date: string) => void; close: () => void;
}) {
  const [start, move] = useState(() => shiftDay(day, -((new Date(day).getUTCDay() + 6) % 7)));
  const [state, update] = useState<{start: string; days?: {date: string; items: ScheduleItem[]}[]}>();
  const [revision, reload] = useState(0);
  useEffect(() => {
    let live = true;
    const dates = Array.from({length: 7}, (_, i) => shiftDay(start, i)).filter(date => validDayInput(date));
    Promise.all(dates.map(async date => ({ date, items: (await listSchedule(date)).items.filter(i =>
      i.startMs != null && ['fixed','course','block'].includes(i.kind)).sort((a,b) => a.startMs! - b.startMs!) })))
      .then(days => { if (live) update({ start, days }); }, () => { if (live) update({ start }); });
    return () => { live = false; };
  }, [start, revision]);
  const last = shiftDay(start, 6);
  const caption = (date: string, year: boolean) =>
    (year ? date.slice(0, 4) + '年' : '') + dayLabel(date).split('星期')[0].trim();
  function changeWeek(amount: number) {
    move(shiftDay(start, amount * 7));
  }
  return <ScheduleDialog title="一周安排" busy={false} dismissOutside onClose={close}>
    <div className="week-browser" onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
      const index = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (!index && event.key !== 'Home' && event.key !== 'End') return;
      const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.week-day'));
      if (!rows.length) return;
      event.preventDefault();
      const current = rows.indexOf(event.target as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
        : current < 0 ? rows.findIndex(row => row.dataset.chosen) : current + index;
      rows[Math.max(0, Math.min(next, rows.length - 1))].focus();
    }}>
      <header><button type="button" className="icon-button" aria-label="上一周" disabled={!validDayInput(shiftDay(start,-1))} onClick={() => changeWeek(-1)}><ChevronLeft size={16}/></button>
        <strong aria-live="polite">{caption(start, true)} – {caption(last, last.slice(0,4) !== start.slice(0,4))}</strong>
        <button type="button" className="icon-button" aria-label="下一周" disabled={!validDayInput(shiftDay(start,7))} onClick={() => changeWeek(1)}><ChevronRight size={16}/></button></header>
      <small>空档从 08:00 算到 22:00，至少 30 分钟</small>
      <div className="week-days" key={start}>
        {state?.start !== start ? <p role="status">正在读取本周安排…</p> : !state.days ?
          <button className="button subtle" onClick={() => { update(undefined); reload(r => r + 1); }}>重新读取</button> :
          state.days.map(({date, items}) => {
            const gaps = dayGaps(date, items);
            return <button type="button" key={date} className="week-day" data-chosen={day === date || undefined}
              aria-current={date === today ? 'date' : undefined} onClick={() => pick(date)}>
              <strong>{dayLabel(date).replace('星期',' 周')}</strong>
              <span className="week-events">{items.map(i => <span key={i.id} data-overlap={i.conflict || undefined}>
                <time>{localTime(i.startMs!)}</time><span>{i.title}{i.conflict && ' · 冲突'}</span></span>)}
                <small>空档{gaps.length ? gaps.map(gap => <time key={gap}>{gap}</time>) : '不足半小时'}</small>
              </span>
            </button>;
          })}
      </div>
    </div>
  </ScheduleDialog>;
}
