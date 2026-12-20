import { TimeField } from './TimeField';
import { fieldError } from './fieldError';
import { AlertTriangle, Bell, MapPin, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { ScheduleDraft, ScheduleItem, SchedulePreview as ChangePreview } from './schedule';

import { DateField } from './DayPicker';
import { localDay, localTime, dayLabel, stamp, validDayInput } from './dates';
export { firstScheduleDay, lastScheduleDay, localDay, localTime, dayLabel, shiftDay, stamp } from './dates';

const shortDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' });

function timeAt(ms: number, day: string) {
  return localDay(ms) === day ? localTime(ms) : shortDate.format(ms) + ' ' + localTime(ms);
}

export function timeRange(item: ScheduleItem, day: string) {
  if (item.kind === 'deadline') return item.dueMs === null ? '日期内' : timeAt(item.dueMs, day) + ' 前';
  if (item.kind === 'unassigned' && item.startMs === null) return item.day ? '仅定日期' : '时间未定';
  if (item.startMs === null) return '时间未定';
  const start = timeAt(item.startMs, day);
  const range = item.endMs === null ? start : start + '–' + timeAt(item.endMs, day);
  return item.kind === 'unassigned' ? range + ' 待安排' : range;
}

export function ScheduleDialog({ title, busy, onClose, children, dismissOutside = false }: {
  dismissOutside?: boolean;
  title: string;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    const previous = document.activeElement;
    if (node && typeof node.showModal === 'function') node.showModal();
    else node?.setAttribute('open', '');
    return () => {
      if (node?.open && typeof node.close === 'function') node.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (node?.querySelector('form:not([hidden]) input:focus')) return;
    const target = node?.querySelector<HTMLElement>('[data-initial-focus]:enabled')
      ?? node?.querySelector<HTMLElement>('form:not([hidden]) input:not(:disabled)')
      ?? node?.querySelector<HTMLElement>('.schedule-dialog-heading h2');
    target?.focus({ preventScroll: true });
  }, [title]);
  return (
    <dialog ref={dialog} className="schedule-dialog" aria-labelledby="schedule-dialog-title"
      onClick={(event) => {
        if (!dismissOutside || busy || event.currentTarget !== event.target) return;
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.repeat && !event.nativeEvent.isComposing) event.preventDefault();
      }}
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
      <div className="schedule-dialog-heading">
        <h2 id="schedule-dialog-title" tabIndex={-1}>{title}</h2>
        <button type="button" className="icon-button" aria-label="关闭" onClick={onClose} disabled={busy}><X size={17} /></button>
      </div>
      {children}
    </dialog>
  );
}

export function ScheduleForm({ day, item, busy, hidden = false, onPreview, onClose }: {
  day: string;
  item?: ScheduleItem;
  hidden?: boolean;
  busy: boolean;
  onPreview: (input: ScheduleDraft) => void;
  onClose: () => void;
}) {
  const editing = item?.kind === 'fixed';
  const [title, setTitle] = useState(item?.title ?? '');
  const [startDay, setStartDay] = useState(item?.startMs == null ? day : localDay(item.startMs));
  const [startTime, setStartTime] = useState(item?.startMs == null ? '' : localTime(item.startMs));
  const [endDay, setEndDay] = useState(item?.endMs == null ? startDay : localDay(item.endMs));
  const [endTime, setEndTime] = useState(item?.endMs == null ? '' : localTime(item.endMs));
  const [place, setPlace] = useState(item?.place ?? '');
  const [reminder, setReminder] = useState(item?.reminderMin == null ? '' : String(item.reminderMin));
  const [error, setError] = useState('');

  const lastInput = useRef<HTMLInputElement>(null);
  const wasHidden = useRef(hidden);
  useLayoutEffect(() => {
    if (wasHidden.current && !hidden) lastInput.current?.focus({ preventScroll: true });
    wasHidden.current = hidden;
  }, [hidden]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const startMs = stamp(startDay, startTime);
    const endMs = endTime ? stamp(endDay, endTime) : undefined;
    if (!title.trim() || !validDayInput(startDay) || !Number.isFinite(startMs)) {
      setError('请填写标题、开始日期和时间。');
      return;
    }
    if ((endDay && !validDayInput(endDay)) || (endMs !== undefined && (!validDayInput(endDay) || !Number.isFinite(endMs) || endMs <= startMs))) {
      setError('结束时间须晚于开始时间。跨天时请选择结束日期。');
      return;
    }
    if (title.trim().length > 200 || place.trim().length > 200) {
      setError('标题和地点最多各填写 200 字。');
      return;
    }
    setError('');
    onPreview({
      action: editing ? 'edit' : 'add',
      title: title.trim(),
      ...(editing ? { id: item.id, rev: item.rev } : {}),
      ...(!editing && item?.sourceId ? {
        sourceId: item.sourceId, sourceRev: item.sourceRev ?? item.rev, evidence: item.evidence ?? undefined,
      } : {}),
      startMs,
      endMs,
      place: place.trim(),
      reminderMin: reminder === '' ? undefined : Number(reminder),
    });
  }

  return (
    <form className="schedule-form" onSubmit={submit} hidden={hidden}
      onFocus={event => { if (event.target instanceof HTMLInputElement) lastInput.current = event.target; }}
      onInvalid={event => fieldError(event, setError)} onInput={() => setError('')}>
      <fieldset className="event-fields" disabled={busy || hidden}>
        <label>标题<input value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} required /></label>
        <div className="event-when">
          <label><span>开始<span className="sr-only">日期</span></span><DateField label="开始日期" value={startDay} required onChange={(next) => {
            if (endDay === startDay) setEndDay(next);
            setStartDay(next);
          }} /></label>
          <label><span className="sr-only">开始时间</span><TimeField value={startTime} required onChange={(value) => setStartTime(value)} /></label>
        </div>
        <div className="event-when">
          <label><span>结束<span className="sr-only">日期</span> <small aria-hidden="true">选填</small></span><DateField label="结束日期" value={endDay} required={!!endTime} onChange={setEndDay} /></label>
          <label><span className="sr-only">结束时间 选填</span><TimeField value={endTime} onChange={(value) => setEndTime(value)} /></label>
        </div>
        <label><span>地点 <small>选填</small></span><input value={place} maxLength={200} onChange={(event) => setPlace(event.target.value)} /></label>
        <div className="event-reminder">
          <label>
            <span>提前提醒<span className="sr-only">（分钟）</span> <small>选填</small></span>
            <span className="event-minutes">
              <input type="number" min={0} max={1440} step={1} value={reminder}
                onChange={(event) => setReminder(event.target.value)} aria-describedby="schedule-reminder-hint" />
              <span aria-hidden="true">分钟</span>
            </span>
          </label>
          <p id="schedule-reminder-hint" className="schedule-field-hint">Mimo 在托盘运行时提醒你。重启后可查看错过的提醒。</p>
        </div>
      </fieldset>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="schedule-dialog-actions">
        <button type="button" className="button subtle" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="button primary" disabled={busy}>{busy ? '正在生成预览…' : '查看预览'}</button>
      </div>
    </form>
  );
}

function ChangeItem({ item }: { item: ScheduleItem }) {
  return (
    <>
      <strong>{item.title}</strong>
      <span>{dayLabel(item.day)} · {timeRange(item, item.day)}</span>
      {item.place && <span><MapPin size={13} />{item.place}</span>}
      {item.reminderMin != null && <span><Bell size={13} />{item.reminderMin === 0 ? '开始时提醒' : '提前 ' + item.reminderMin + ' 分钟提醒'}</span>}
    </>
  );
}

export function SchedulePreview({ preview, busy, onConfirm, onClose, onBack }: {
  onBack?: () => void;
  preview: ChangePreview;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <div className="schedule-preview">
      <div className="schedule-preview-changes">
        {preview.before && <section><h3>原安排</h3><ChangeItem item={preview.before} /></section>}
        <section><h3>{preview.before ? '修改后的安排' : '新增安排'}</h3><ChangeItem item={preview.after} /></section>
      </div>
      {preview.after.evidence && <blockquote>{preview.after.evidence}</blockquote>}
      {preview.conflicts.length > 0 && (
        <section className="schedule-preview-conflicts">
          <h3><AlertTriangle size={15} />与以下安排重叠</h3>
          <ul>{preview.conflicts.map((item) => <li key={item.id}><ChangeItem item={item} /></li>)}</ul>
        </section>
      )}
      <div className="schedule-dialog-actions">
        <button type="button" className="button subtle" disabled={busy} onClick={onClose}>取消</button>
        {onBack && <button type="button" className="button subtle" disabled={busy} onClick={onBack}>返回修改</button>}
        <button type="button" className="button primary" disabled={busy} onClick={onConfirm}>{busy ? '正在保存…' : '确认变更'}</button>
      </div>
    </div>
  );
}

export function GoalDateForm({ item, busy, onSave, onClose }: {
  item: ScheduleItem;
  busy: boolean;
  onSave: (day: string | null) => void;
  onClose: () => void;
}) {
  const [date, setDate] = useState(item.goalDay ?? '');
  return (
    <form className="schedule-form" noValidate onSubmit={(event) => { event.preventDefault(); if (!date || validDayInput(date)) onSave(date || null); }}>
      <p>{item.title}</p>
      <fieldset disabled={busy}>
        <label>考试日期<DateField label="考试日期" value={date} onChange={setDate} /></label>
      </fieldset>
      <div className="schedule-dialog-actions">
        <button type="button" className="button subtle" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="button primary" disabled={busy || (!!date && !validDayInput(date))}>保存考试日期</button>
      </div>
    </form>
  );
}
