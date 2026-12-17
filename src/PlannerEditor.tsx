import { DateField } from './DayPicker';
import { fieldError } from './fieldError';
import { validDayInput } from './dates';
import { TimeField } from './TimeField';
import { Choice } from './Choice';
import { useEffect, useState, type FormEvent } from 'react';
import { readProfile, routines } from './welcomeProfile';
import { dayLabel, localDay, localTime, shiftDay, stamp, timeRange } from './ScheduleEditor';
import { planCandidates, type PlanDraft, type PlanInterval, type PlanPreview, type PlanTask, type ScheduleItem } from './schedule';

export const minuteMs = 60_000;

export function itemMinutes(item: ScheduleItem) {
  if (item.minutes != null) return item.minutes;
  if (item.startMs == null || item.endMs == null) return undefined;
  return (item.endMs - item.startMs) / minuteMs;
}

export function canPlace(item: ScheduleItem) {
  return !item.done && (item.kind === 'unassigned' || item.kind === 'deadline')
    && (item.id.startsWith('memo:') || item.id.startsWith('entry:'));
}

export type PlanIntent =
  | { kind: 'place'; item?: ScheduleItem; start?: number }
  | { kind: 'adjust' }
  | { kind: 'course'; item: ScheduleItem };

interface FormControls {
  busy: boolean;
  hidden: boolean;
  onClose: () => void;
  onPreview: (draft: PlanDraft) => void;
}

function FormActions({ busy, onClose, canSubmit = true }: Pick<FormControls, 'busy' | 'onClose'> & { canSubmit?: boolean }) {
  return <div className="schedule-dialog-actions">
    <button type="button" className="button subtle" disabled={busy} onClick={onClose}>取消</button>
    <button type="submit" className="button primary" disabled={busy || !canSubmit}>{busy ? '正在生成预览…' : '查看预览'}</button>
  </div>;
}

function positiveMinutes(value: string) {
  const minutes = Number(value);
  return Number.isInteger(minutes) && minutes > 0 && minutes <= 1440 ? minutes : undefined;
}

const taskRef = (item: ScheduleItem): PlanTask => ({ id: item.id, rev: item.rev });

function PlaceForm({ item, day, start, busy, hidden, onClose, onPreview }: FormControls & {
  item: ScheduleItem; day: string; start?: number;
}) {
  const block = item.kind === 'block';
  const initialStart = start ?? item.startMs;
  const [time, setTime] = useState(initialStart == null ? '' : localTime(initialStart));
  const [minutes, setMinutes] = useState(block ? String(itemMinutes(item) ?? '') : '');
  const [locked, setLocked] = useState(block && item.locked);
  const [error, setError] = useState('');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const startMs = stamp(day, time);
    const duration = positiveMinutes(minutes);
    if (!Number.isFinite(startMs) || duration === undefined) {
      setError('请填写开始时间和执行分钟数。');
      return;
    }
    setError('');
    onPreview({ day, action: 'place', startMs, tasks: [{ ...taskRef(item), minutes: duration, locked }] });
  }

  return <form className="schedule-form" hidden={hidden} onSubmit={submit}
    onInvalid={event => fieldError(event, setError)} onInput={() => setError('')}>
    <p className="planner-form-title">{item.title}</p>
    {item.dueMs !== null && <p className="schedule-field-hint">截止 {dayLabel(localDay(item.dueMs))} {localTime(item.dueMs)}</p>}
    <fieldset disabled={busy || hidden}>
      <div className="schedule-form-times">
        <label>开始时间<TimeField value={time} required onChange={(value) => setTime(value)} /></label>
        <label>执行分钟数<input type="number" min={1} max={1440} step={1} value={minutes} required
          onChange={(event) => setMinutes(event.target.value)} /></label>
      </div>
      <label className="planner-check"><input type="checkbox" checked={locked} onChange={(event) => setLocked(event.target.checked)} />锁定时间</label>
    </fieldset>
    {error && <p className="error-text" role="alert">{error}</p>}
    <FormActions busy={busy} onClose={onClose} />
  </form>;
}

function CourseForm({ day, item, busy, hidden, onClose, onPreview }: FormControls & { day: string; item: ScheduleItem }) {
  const [date, setDate] = useState(item.startMs == null ? day : localDay(item.startMs));
  const [start, setStart] = useState(item.startMs == null ? '' : localTime(item.startMs));
  const [end, setEnd] = useState(item.endMs == null ? '' : localTime(item.endMs));
  const [place, setPlace] = useState(item.place ?? '');
  const [error, setError] = useState('');
  return <form className="schedule-form" hidden={hidden} onInvalid={event => fieldError(event, setError)}
    onInput={() => setError('')} onSubmit={(event) => {
    event.preventDefault();
    const startMs = stamp(date, start);
    const endMs = stamp(date, end);
    if (!validDayInput(date, localDay()) || !(startMs < endMs)) {
      setError('请选择实际日期，结束须晚于开始。');
      return;
    }
    setError('');
    onPreview({ day, action: 'courseMove', tasks: [taskRef(item)], startMs, endMs, place: place.trim() });
  }}>
    <p className="planner-form-title">{item.title}</p>
    <fieldset disabled={busy || hidden}>
      <label>实际日期<DateField label="实际日期" min={localDay()} value={date} required onChange={setDate} /></label>
      <div className="schedule-form-times">
        <label>开始时间<TimeField value={start} required onChange={(value) => setStart(value)} /></label>
        <label>结束时间<TimeField value={end} required onChange={(value) => setEnd(value)} /></label>
      </div>
      <label>地点 <small>选填</small><input value={place} maxLength={200} onChange={(event) => setPlace(event.target.value)} /></label>
    </fieldset>
    {error && <p className="error-text" role="alert">{error}</p>}
    <FormActions busy={busy} onClose={onClose} />
  </form>;
}

function useCandidates(day: string) {
  const [result, setResult] = useState<{ items: ScheduleItem[]; error: boolean } | null>(null);
  useEffect(() => {
    let active = true;
    void planCandidates(day).then(
      (items) => { if (active) setResult({ items, error: false }); },
      () => { if (active) setResult({ items: [], error: true }); },
    );
    return () => { active = false; };
  }, [day]);
  return result;
}

function ChooseTaskForm({ day, ...controls }: FormControls & { day: string }) {
  const candidates = useCandidates(day);
  const [selectedId, setSelectedId] = useState('');
  const items = candidates?.items.filter(canPlace) ?? [];
  const selected = items.find((item) => item.id === selectedId);
  return <>
    {!controls.hidden && <div className="planner-choose">
      <label>事项<Choice value={selectedId} disabled={controls.busy || items.length === 0}
        onChange={(event) => setSelectedId(event.target.value)}>
        <option value="">选择事项</option>
        {items.map((item) => <option value={item.id} key={item.id}>{item.title}</option>)}
      </Choice></label>
      {!candidates && <p role="status">正在读取事项…</p>}
      {candidates?.error && <p className="error-text" role="alert">暂时无法读取事项。</p>}
      {candidates && !candidates.error && items.length === 0 && <p>没有可以安排的事项。</p>}
    </div>}
    {selected && <PlaceForm key={selected.id} day={day} item={selected} {...controls} />}
  </>;
}

type TaskOptions = { minutes: string; minChunk: string; split: boolean };
const blankTask: TaskOptions = { minutes: '', minChunk: '', split: false };
const initialBreak = { start: '', end: '' };

function intervalEnd(day: string, time: string) {
  return time === '00:00' ? stamp(shiftDay(day, 1), time) : stamp(day, time);
}

function AdjustForm({ day, now, busy, hidden, onClose, onPreview }: FormControls & { day: string; now: number }) {
  const candidates = useCandidates(day);
  const [selected, setSelected] = useState<Record<string, TaskOptions>>({});
  const [routine] = useState(() => routines[readProfile()?.routine ?? 'free']);
  const [start, setStart] = useState(() => {
    if (day !== localDay(now)) return routine.start;
    const nextMinute = Math.ceil(now / minuteMs) * minuteMs;
    if (localDay(nextMinute) !== day) return '';
    const time = localTime(nextMinute);
    if (routine.end !== '00:00' && time >= routine.end) return '';
    return time > routine.start ? time : routine.start;
  });
  const [end, setEnd] = useState(routine.end);
  const [buffer, setBuffer] = useState('');
  const [breaks, setBreaks] = useState<Record<number, { start: string; end: string }>>({});
  const [nextBreak, setNextBreak] = useState(1);
  const [error, setError] = useState('');
  const items = candidates?.items.filter((item) =>
    canPlace(item) || (item.kind === 'block' && !item.locked && item.startMs !== null && item.startMs > now),
  ) ?? [];
  const assigned = new Set(items.filter((item) => item.kind === 'block').map((item) => item.parentId));
  const selectedItems = items.filter((item) => selected[item.id]);

  function toggle(id: string, checked: boolean) {
    setSelected((previous) => {
      const next = { ...previous };
      if (checked) next[id] = blankTask;
      else delete next[id];
      return next;
    });
  }

  function update(id: string, patch: Partial<TaskOptions>) {
    setSelected((previous) => ({ ...previous, [id]: { ...previous[id], ...patch } }));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selectedItems.length === 0) return;
    const startMs = stamp(day, start);
    const endMs = intervalEnd(day, end);
    if (!(startMs < endMs) || endMs <= Date.now()) {
      setError('请选择尚未结束的时间范围，结束须晚于开始。');
      return;
    }
    const rest = Object.values(breaks).map(({ start, end }) => ({ startMs: stamp(day, start), endMs: intervalEnd(day, end) }));
    if (rest.some((entry) => !(entry.startMs < entry.endMs))) {
      setError('请检查休息时间，结束须晚于开始。');
      return;
    }
    const tasks: PlanTask[] = [];
    for (const item of selectedItems) {
      const task = taskRef(item);
      if (item.kind !== 'block') {
        const choice = selected[item.id];
        task.minutes = positiveMinutes(choice.minutes);
        if (choice.split) {
          task.minChunk = positiveMinutes(choice.minChunk);
          if (task.minChunk === undefined || task.minutes === undefined || task.minChunk > task.minutes) {
            setError('分段时请填写执行分钟数，并填写不超过总时长的每段最少分钟数。');
            return;
          }
        }
      }
      tasks.push(task);
    }
    setError('');
    onPreview({ action: 'adjust', day, tasks, startMs, endMs, breaks: rest, bufferMin: buffer === '' ? undefined : Number(buffer) });
  }

  return <form className="schedule-form planner-adjust" hidden={hidden} onSubmit={submit}
    onInvalid={event => fieldError(event, setError)} onInput={() => setError('')}>
    <fieldset disabled={busy || hidden}>
      <div className="schedule-form-times">
        <label>允许开始<TimeField value={start} required onChange={(value) => setStart(value)} /></label>
        <label>允许结束<TimeField value={end} required onChange={(value) => setEnd(value)} /></label>
      </div>
      <p className="schedule-field-hint">时间按当天计算。结束选 00:00 表示到当天结束。</p>
      <label>安排间隔（分钟） <small>选填</small><input type="number" min={0} max={1440} step={1} value={buffer}
        onChange={(event) => setBuffer(event.target.value)} /></label>
      <div className="planner-breaks">
        <button type="button" className="button subtle" onClick={() => {
          setBreaks((previous) => ({ ...previous, [nextBreak]: initialBreak }));
          setNextBreak(nextBreak + 1);
        }}>添加休息</button>
        {Object.entries(breaks).map(([id, rest], index) => <div className="planner-break" key={id}>
          <label>休息 {index + 1} 开始<TimeField required value={rest.start} onChange={(value) =>
            setBreaks({ ...breaks, [id]: { ...rest, start: value } })} /></label>
          <label>休息 {index + 1} 结束<TimeField required value={rest.end} onChange={(value) =>
            setBreaks({ ...breaks, [id]: { ...rest, end: value } })} /></label>
          <button type="button" className="button subtle" aria-label={'移除休息 ' + (index + 1)} onClick={() => {
            const next = { ...breaks };
            delete next[Number(id)];
            setBreaks(next);
          }}>移除</button>
        </div>)}
      </div>
      {!candidates && <p role="status">正在读取事项…</p>}
      {candidates?.error && <p className="error-text" role="alert">暂时无法读取事项。可关闭后重试。</p>}
      {candidates && !candidates.error && items.length === 0 && <p>当天没有可调整的事项。</p>}
      {items.length > 0 && <div className="planner-task-list" role="group" aria-label="本次调整的事项">
        {items.map((item) => {
          const choice = selected[item.id];
          return <div className="planner-task" key={item.id}>
            <label className="planner-check"><input type="checkbox" checked={Boolean(choice)}
              onChange={(event) => toggle(item.id, event.target.checked)} />
            <span>{item.title}{item.kind === 'block' && <small> · {timeRange(item, day)}</small>}
              {assigned.has(item.id) && <small> · 另加时段</small>}</span></label>
            {item.dueMs !== null && <small className="planner-task-details">截止 {dayLabel(localDay(item.dueMs))} {localTime(item.dueMs)}</small>}
            {choice && item.kind !== 'block' && <div className="planner-task-details">
              <label>执行分钟数<input type="number" min={1} max={1440} step={1} aria-label={item.title + ' 执行分钟数'}
                value={choice.minutes} onChange={(event) => update(item.id, { minutes: event.target.value })} /></label>
              <label className="planner-check"><input type="checkbox" checked={choice.split}
                onChange={(event) => update(item.id, { split: event.target.checked })} />允许分段</label>
              {choice.split && <label>每段至少（分钟）<input type="number" min={1} max={1440} step={1} required value={choice.minChunk}
                onChange={(event) => update(item.id, { minChunk: event.target.value })} /></label>}
            </div>}
          </div>;
        })}
      </div>}
    </fieldset>
    {error && <p className="error-text" role="alert">{error}</p>}
    {items.length > 0 && !selectedItems.length && <p className="schedule-field-hint">请选择本次要安排的事项。</p>}
    <FormActions busy={busy} onClose={onClose} canSubmit={selectedItems.length > 0} />
  </form>;
}

export function PlannerEditor({ intent, day, now, ...controls }: FormControls & { intent: PlanIntent; day: string; now: number }) {
  if (intent.kind === 'adjust') return <AdjustForm day={day} now={now} {...controls} />;
  if (intent.kind === 'course') return <CourseForm day={day} item={intent.item} {...controls} />;
  if (!intent.item) return <ChooseTaskForm day={day} {...controls} />;
  return <PlaceForm day={day} item={intent.item} start={intent.start} {...controls} />;
}

function changeDetail(item: ScheduleItem, fallbackDay: string) {
  const day = item.startMs == null ? (item.day || fallbackDay) : localDay(item.startMs);
  return dayLabel(day) + ' · ' + timeRange(item, day) + (item.place ? ' · ' + item.place : '') + (item.kind === 'block' && item.locked ? ' · 已锁定' : '');
}

function freeTime(slot: PlanInterval, day: string) {
  return localTime(slot.startMs) + '–' + (localDay(slot.endMs) === day ? localTime(slot.endMs) : '24:00');
}

export function PlannerPreview({ data, day, busy, onApply, onBack, onClose }: {
  data: PlanPreview; day: string; busy: boolean; onApply: () => void; onBack?: () => void; onClose: () => void;
}) {
  return <div className="schedule-preview planner-preview">
    {data.changes.length === 0 && <p role="status">没有可应用的变更。</p>}
    {data.changes.map(({ before, after, reason }, index) => <section key={(after?.id ?? before?.id) + '/' + index}>
      <h3>{after?.title ?? before?.title}</h3>
      {before && <span>原安排 {changeDetail(before, day)}</span>}
      <span>{after ? '新安排 ' + changeDetail(after, day) : '从日程移除'}</span>
      {reason && <span>{reason}</span>}
    </section>)}
    {data.skipped.length > 0 && <section className="schedule-preview-conflicts">
      <h3>未安排</h3>
      <ul>{data.skipped.map(({ title, reason }, index) => <li key={index}><strong>{title}</strong><span>{reason}</span></li>)}</ul>
    </section>}
    {data.free.length > 0 && <section><h3>可用空档</h3><span>{data.free.map((slot) => freeTime(slot, day)).join('、')}</span></section>}
    <div className="schedule-dialog-actions">
      <button type="button" className="button subtle" disabled={busy} onClick={onClose}>取消</button>
      {onBack && <button type="button" className="button subtle" disabled={busy} onClick={onBack}>返回修改</button>}
      {data.token && <button type="button" className="button primary" disabled={busy} onClick={onApply}>{busy ? '正在应用…' : '应用变更'}</button>}
    </div>
  </div>;
}
