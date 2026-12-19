import { useEffect, useRef, useState } from 'react';
import { applyBundle, catalog, label, prepareBundle, undoBundle, type Bundle, type Catalog } from './exchange';
import { ScheduleDialog } from './ScheduleEditor';
import { Choice } from './Choice';
import { TimeField } from './TimeField';
import { localDay, localTime } from './dates';
import { moveRows, repeatRows, type Shift } from './shifts';
import './exchange.css';

type Props = { shift?: Shift; bundle?: Bundle; close: () => void; changed?: () => void };
export function BatchPanel({shift, bundle, close, changed}: Props) {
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
  useEffect(() => {
    let live = true;
    void catalog(!!bundle).then(value => { if (live) setData(value); }, () => { if (live) fail('无法读取日程。'); });
    return () => { live = false; };
  }, [bundle,revision]);
  const candidates = data?.events.filter(e => shift?.kind === 'move' && e.id && !e.masked && !e.readonly &&
    localDay(e.startMs) === shift.day && e.title.includes(shift.title)) ?? [];
  const target = candidates.length === 1 ? candidates[0] : candidates.find(e => e.id === id);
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
        preview = prepareBundle(data, {events: moveRows(shift, target, data.events, following),notes:[]});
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
          {candidates.length > 1 && <Choice aria-label="要修改的安排" value={id} onChange={e => {choose(e.target.value); extend(false);}}>
            <option value="">找到多项，请选择</option>
            {candidates.map(e => <option key={e.id} value={e.id!}>{e.title} · {localTime(e.startMs)} {e.place}</option>)}
          </Choice>}
          {target && <p>原安排 · {label(target)}</p>}
          {target?.series && <Choice aria-label="修改范围" value={following ? 'all' : 'one'} onChange={e => extend(e.target.value === 'all')}>
            <option value="one">只改这一次</option><option value="all">这次及同组后续安排</option>
          </Choice>}
        </>}
        {warning && <p role="alert">{warning}</p>}
        {preview && <>
          <p>{preview.events.length} 项日程{preview.notes.length > 0 && ' · ' + preview.notes.length + ' 条备忘'}{preview.skipped > 0 && ' · 已跳过 ' + preview.skipped + ' 项重复内容'}</p>
          <div className="batch-rows" tabIndex={0} aria-label="核对本次变更">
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
        {error && !saved ? <button type="button" className="button primary" onClick={() => {setData(undefined); fail(''); refresh(r => r+1);}}>重新预览</button> :
          preview && preview.events.length + preview.notes.length > 0 && <button type="button" className="button primary" disabled={busy}
          onClick={() => void commit()}>{preview.conflicts.length ? '保留冲突并继续' : bundle ? '确认导入' : '确认更改'}</button>}
      </div>
    </div>
  </ScheduleDialog>;
}
