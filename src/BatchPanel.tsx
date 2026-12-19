import { useEffect, useRef, useState } from 'react';
import { applyBundle, catalog, label, prepareBundle, undoBundle, type Bundle, type Catalog } from './exchange';
import { ScheduleDialog } from './ScheduleEditor';
import { Choice } from './Choice';
import { TimeField } from './TimeField';
import { localDay, localTime, dayLabel } from './dates';
import { DayPicker } from './DayPicker';
import { relativeChange, timeAnswer, rangeText, type TimeRange } from './timeIntent';
import { moveRows, repeatRows, type Shift } from './shifts';
import './exchange.css';

type Props = { shift?: Shift; reference?: string; bundle?: Bundle; close: () => void; changed?: () => void };
export function BatchPanel({shift, reference, bundle, close, changed}: Props) {
  const [data, setData] = useState<Catalog>();
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  const lock = useRef(false);
  const [saved, receipt] = useState('');
  const [count, weeks] = useState(4);
  const [reminder, remind] = useState(-1);
  const [following, extend] = useState(false);
  const [id, choose] = useState('');
  const [start, setStart] = useState(shift?.start ?? '');
  const [end, setEnd] = useState(shift?.end ?? '');
  const [revision, refresh] = useState(0);
  const move = shift?.kind === 'move' && shift.to ? shift : null;
  const [destination, setDestination] = useState(move?.to ?? '');
  const [reply, setReply] = useState(move?.question ?? '');
  const correction = useRef<HTMLInputElement>(null);
  const [period, setPeriod] = useState(move?.start ? (move.start >= '13:00' ? '晚上' : '上午') : '');
  const [needsTime, requireTime] = useState(!!move?.question);
  const candidates = data?.events.filter(e => shift?.kind === 'move' && e.id && !e.masked && !e.readonly &&
    localDay(e.startMs) === shift.day && e.title.includes(shift.title)) ?? [];
  const target = id ? candidates.find(e => e.id === id) : candidates.length === 1 ? candidates[0] : undefined;
  const raw = reply.normalize('NFKC').replace(/\s+/g,'').replace(/[。!]$/, '');
  const relative = relativeChange(raw);
  const useOriginal = !!target && !start && (!needsTime || (move?.question && relativeChange(move.question)))
    && (relative || /^(?:到|至|结束于|结束时间|下班时间)/.test(raw));
  const baseStart = start || (useOriginal && target ? localTime(target.startMs) : '');
  const baseEnd = end || (useOriginal && target?.endMs != null ? localTime(target.endMs) : '');
  const answer = timeAnswer(reply, reference ?? localDay(), {
    day: destination, period, range: baseStart ? { start: baseStart, end: baseEnd,
      nextDay: baseEnd && baseEnd < baseStart ? true : undefined } : null,
  }, !needsTime);
  function revise(value: TimeRange | null, date = answer.day) {
    setDestination(date);
    setStart(value?.start ?? '');
    setEnd(value?.end ?? '');
    setPeriod(value ? (value.start >= '13:00' ? '晚上' : '上午') : answer.period);
    requireTime(!value && (needsTime || !!answer.hint));
    setReply('');
    correction.current?.focus({preventScroll: true});
  }
  useEffect(() => {
    let live = true;
    void catalog(!!bundle).then(value => { if (live) setData(value); }, () => { if (live) fail('无法读取日程。'); });
    return () => { live = false; };
  }, [bundle,revision]);
  const title = bundle ? '导入日程' : shift?.kind === 'repeat' ? '每周安排' : shift?.kind === 'move' && !shift.to ? '取消安排' : '调整安排';
  let preview: ReturnType<typeof prepareBundle> | undefined;
  let warning = '';
  if (data && !saved) {
    try {
      if (bundle) preview = prepareBundle(data, bundle);
      else if (shift?.kind === 'repeat') {
        if (!start || !end || end === start) warning = '请检查开始和结束时间。';
        else preview = prepareBundle(data, {events: repeatRows({...shift,start,end}, count, reminder === -1 ? null : reminder),notes:[]});
      } else if (shift?.kind === 'move' && target) {
        const unresolved = move && !answer.range && (needsTime || answer.hint);
        if (unresolved) warning = answer.options ? '' : answer.hint || '请补充开始时间';
        else {
          const revisedShift = move ? { ...move, question: undefined, to: answer.day,
            start: answer.range?.start ?? '', end: answer.range?.end ?? '' } : shift;
          const rows = moveRows(revisedShift, target, data.events, following);
          if (move && rows[0]?.startMs === target.startMs && rows[0]?.endMs === target.endMs && !following)
            warning = '时间没有变化，再换一个时间试试。';
          else preview = prepareBundle(data, {events: rows, notes: []});
        }
      }
    } catch (reason) { warning = reason instanceof Error ? reason.message : '请检查安排。'; }
  }
  async function commit() {
    if (lock.current || !data) return;
    lock.current = true;
    wait(true);
    fail('');
    try {
      if (saved) {
        await undoBundle(saved);
        changed?.();
        close();
      } else if (preview) {
        receipt(await applyBundle(data.version, preview));
        changed?.();
      }
    } catch (reason) {
      fail(saved ? '记录已变化，无法直接撤销，请在日程中核对。' : reason === 'duplicate' ? '发现重复内容，本次未写入。' : '日程可能有变化，本次未写入，请重新预览。');
    } finally { lock.current = false; wait(false); }
  }
  return <ScheduleDialog title={title} busy={busy} onClose={close}>
    <div className="batch-panel">
      {saved ? <p role="status">{bundle ? '导入完成。' : '已更新日程。'}关闭前可以撤销这次操作。</p> :
      !data ? !error && <p role="status">正在核对本地日程…</p> : <>
        {shift?.kind === 'repeat' && <>
          <strong>{shift.title} · 从 {shift.day} 起</strong>
          <div className="shift-line"><TimeField aria-label="每周开始" value={start} onChange={setStart}/><span>{end < start ? '至次日' : '至'}</span><TimeField aria-label="每周结束" value={end} onChange={setEnd}/></div>
          <div className="shift-line"><Choice aria-label="重复周数" value={count} onChange={e => weeks(+e.target.value)}>
            {Array.from({length:52},(_,i) => <option key={i} value={i+1}>连续 {i+1} 周</option>)}
          </Choice><Choice aria-label="班次提醒" value={reminder} onChange={e => remind(+e.target.value)}>
            <option value="-1">不提醒</option>{[5,10,15,30,60].map(n => <option key={n} value={n}>提前 {n} 分钟</option>)}
          </Choice></div>
        </>}
        {shift?.kind === 'move' && <>
          {!candidates.length && <p>{shift.day} 没找到可修改的「{shift.title}」。原文已保存。</p>}
          {candidates.length > 1 && <Choice aria-label="要修改的安排" value={id} onChange={e => {
            choose(e.target.value);
            extend(false);
            setStart(move?.start ?? '');
            setEnd(move?.end ?? '');
            setDestination(move?.to ?? '');
            setReply(move?.question ?? '');
            setPeriod(move?.start ? (move.start >= '13:00' ? '晚上' : '上午') : '');
            requireTime(!!move?.question);
          }}>
            <option value="">找到多项，请选择</option>
            {candidates.map(e => <option key={e.id} value={e.id!}>{e.title} · {localTime(e.startMs)} {e.place}</option>)}
          </Choice>}
          {target && <p>原安排 · {label(target)}</p>}
          {target && move && <div className="shift-edit">
            <div className="shift-when">
              <DayPicker field="改期日期" day={answer.day} today={localDay()} disabled={busy}
                onChange={date => revise(answer.range, date)} />
              <span>{dayLabel(answer.day).replace('星期',' 周')}</span>
              <input ref={correction} type="text" aria-label="继续改期" placeholder={needsTime ? '补充时间' : '改到周一，或晚上七点'}
                spellCheck={false} autoComplete="off" value={reply} maxLength={50} disabled={busy}
                onChange={event => setReply(event.target.value)}
                onKeyDown={event => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat) return;
                  event.preventDefault();
                  if (reply && (!answer.hint || answer.partial)) revise(answer.range);
                }} />
              {reply && (!answer.hint || answer.partial) && <button className="button subtle" type="button" disabled={busy}
                onClick={() => revise(answer.range)}>再补充</button>}
            </div>
            {answer.options && <div className="time-options"><span>{answer.hint}</span>
              {answer.options.map(option => <button type="button" className="button subtle" key={option.start}
                disabled={busy} onClick={() => revise(option)}>{rangeText(option)}</button>)}
            </div>}
          </div>}
          {target?.series && <Choice aria-label="修改范围" value={following ? 'all' : 'one'} onChange={e => extend(e.target.value === 'all')}>
            <option value="one">只改这一次</option><option value="all">这次及同组后续安排</option>
          </Choice>}
        </>}
        {warning && <p role="alert">{warning}</p>}
        {preview && <>
          <p>{preview.events.length} 项日程{preview.notes.length > 0 && ' · ' + preview.notes.length + ' 条备忘'}{preview.skipped > 0 && ' · 已跳过 ' + preview.skipped + ' 项重复内容'}</p>
          <div className="batch-rows" aria-live={move ? "polite" : undefined} tabIndex={0} aria-label="核对本次变更">
            {preview.conflicts.map((s,i) => <p className="batch-conflict" key={i}>冲突 · {s}</p>)}
            {preview.events.map((e,i) => <div key={i}>{e.cancel && '取消 · '}{label(e)}{e.reminderMin != null && ' · 提前 ' + e.reminderMin + ' 分钟'}</div>)}
            {preview.notes.map(([kind,text],i) => <div key={i}>{kind === 'task' ? '待办' : '随手记'} · {text}</div>)}
          </div>
        </>}
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="schedule-dialog-actions">
        {saved && !error && <button className="button subtle" type="button" disabled={busy} onClick={() => void commit()}>撤销</button>}
        <button className="button subtle" type="button" disabled={busy} onClick={close}>{saved ? '完成' : '关闭'}</button>
        {error && !saved ? <button type="button" className="button primary" onClick={() => {setData(undefined); extend(false); choose(''); fail(''); refresh(r => r+1);}}>重新预览</button> :
          preview && preview.events.length + preview.notes.length > 0 && <button type="button" className="button primary" disabled={busy}
          onClick={() => void commit()}>{preview.conflicts.length ? '保留冲突并继续' : bundle ? '确认导入' : '确认更改'}</button>}
      </div>
    </div>
  </ScheduleDialog>;
}
