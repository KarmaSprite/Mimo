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
  for (const item of events) {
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
  return <ScheduleDialog title="一周安排" busy={false} dismissOutside onClose={close}>
    <div className="week-browser">
      <header><button type="button" className="icon-button" aria-label="上一周" disabled={!validDayInput(shiftDay(start,-1))} onClick={() => move(shiftDay(start,-7))}><ChevronLeft size={16}/></button>
        <strong>{start.replaceAll('-', '.')} – {shiftDay(start,6).slice(5).replace('-', '.')}</strong>
        <button type="button" className="icon-button" aria-label="下一周" disabled={!validDayInput(shiftDay(start,7))} onClick={() => move(shiftDay(start,7))}><ChevronRight size={16}/></button></header>
      <small>显示 08:00 至 22:00 之间至少半小时的空档。选一天查看详情。</small>
      {state?.start !== start ? <p role="status">正在读取本周安排…</p> : !state.days ?
        <button className="button subtle" onClick={() => reload(r => r + 1)}>重新读取</button> :
        state.days.map(({date, items}) => <button type="button" key={date} className="week-day" aria-current={date === today ? 'date' : undefined}
          onClick={() => pick(date)}><strong>{dayLabel(date).replace('星期',' 周')}</strong>
          <span>{items.map(i => <span key={i.id} data-overlap={i.conflict || undefined}>{localTime(i.startMs!)} {i.title}{i.conflict && ' · 冲突'}</span>)}
          <small>{'空档　' + (dayGaps(date,items).join('　') || '不足半小时')}</small></span></button>)}
    </div>
  </ScheduleDialog>;
}
