import { BatchPanel } from './BatchPanel';
import { parseShift, type Shift } from './shifts';
import { fieldError } from './fieldError';
import { DayPicker } from './DayPicker';
import { TimeField } from './TimeField';
import { isTauri } from '@tauri-apps/api/core';
import { Clock3, Keyboard, Undo2, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { setAgendaIntent } from './agenda';
import { watchMemos, type Memo } from './memos';
import { confirmSchedule, previewSchedule, undoSchedule, type SchedulePreview } from './schedule';
import { dayLabel, localDay, shiftDay, stamp, timeRange } from './ScheduleEditor';
import { isValidDay, memoIntent, memoReference, rangeText, timeAnswer, type TimeDraft, type TimeRange } from './timeIntent';
import { readProfile } from './welcomeProfile';
import './time-prompt.css';

interface Question {
  shift?: Shift;
  ambiguous?: string;
  reference: string;
  id: string;
  rev: number;
  title: string;
  original: string;
  period: string;
  day: string;
  range: TimeRange | null;
  finishCapture?: () => void;
}

interface TimeRequest { memo: Memo; day: string }

function questionFor(memo: Memo, day: string, intent: ReturnType<typeof memoIntent>): Question {
  const work = intent.kind === 'work' ? intent : null;
  return {
    id: memo.id, rev: memo.rev, day, reference: memoReference(memo),
    original: (memo.plain.trim() || memo.title.trim()).slice(0, 100),
    title: work?.title ?? (memo.title.trim() || memo.plain.trim()).slice(0, 80),
    period: work?.period ?? '', range: work?.range ?? null, ambiguous: work?.ambiguous,
  };
}

function available(memo: Memo) {
  return !memo.masked && !memo.archived && memo.deletedMs == null;
}

export function useTimePrompt(onChanged?: () => void) {
  const [question, setQuestion] = useState<Question | null>(null);

  const saved = useCallback((memo: Memo, finishCapture?: () => void) => {
    if (!available(memo)) return false;
    const shift = parseShift(memo.plain.trim() || memo.title, memoReference(memo));
    if (shift && readProfile()?.questions !== 'quiet') {
      setQuestion({ ...questionFor(memo, shift.day, {kind:'note'}), shift, finishCapture });
      return true;
    }
    const intent = memoIntent(memo);
    // Only the classification and date belong in local preferences.
    try {
      setAgendaIntent(memo.id, intent.kind === 'work' ? { kind: 'work', day: intent.day } : intent);
    } catch { /* A failed local preference write must not turn a saved memo into a failed draft. */ }
    if (intent.kind !== 'work' || readProfile()?.questions === 'quiet') {
      setQuestion(null);
      return false;
    }
    setQuestion({ ...questionFor(memo, intent.day, intent), finishCapture });
    return true;
  }, []);

  useEffect(() => {
    function request(event: Event) {
      const { memo, day } = (event as CustomEvent<TimeRequest>).detail;
      if (available(memo) && isValidDay(day)) setQuestion(questionFor(memo, day, memoIntent(memo)));
    }
    window.addEventListener('mimo:request-time', request);
    return () => window.removeEventListener('mimo:request-time', request);
  }, []);

  useEffect(() => {
    if (!question || !isTauri()) return;
    const subscription = watchMemos(({ id, rev, masked }) => {
      // A conflict may also contain the title of the newly masked memo.
      if (masked || (id === question.id && rev !== question.rev)) {
        setQuestion((current) => current === question ? null : current);
      }
    });
    void subscription.catch(() => undefined);
    return () => { void subscription.then((stop) => stop()).catch(() => undefined); };
  }, [question]);

  const close = useCallback(() => setQuestion((current) => current === question ? null : current), [question]);
  const panel = question?.shift ? <BatchPanel key={question.id} shift={question.shift} reference={question.reference} changed={onChanged}
    close={() => { close(); question.finishCapture?.(); }}/> : question && (
    <TimePrompt key={[question.id, question.rev, question.day].join('/')}
      question={question} close={close} onChanged={onChanged} />
  );
  return { saved, panel, close };
}

// A page switch unmounts the footer. Keep edits only for this live question.
// Never cache source text, preview tokens or conflict data in storage.
type ReplyDraft = { context: TimeDraft; reply: string; picked: TimeRange; manual: boolean };
const drafts = new WeakMap<Question, ReplyDraft>();

function TimePrompt({ question, close, onChanged }: {
  question: Question;
  close: () => void;
  onChanged?: () => void;
}) {
  const { id, rev, title } = question;
  const [resume] = useState(() => drafts.get(question));
  const [paused, pause] = useState(false);
  const [context, setContext] = useState<TimeDraft>(resume?.context ?? { day: question.day, period: question.period, range: question.range });
  const replyField = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const [manual, setManual] = useState(resume?.manual ?? !!question.range);
  const [picked, setPicked] = useState<TimeRange>(resume?.picked ?? question.range ?? { start: '', end: '' });
  const [reply, setReply] = useState(resume?.reply ?? question.ambiguous ?? '');
  const [conflict, setConflict] = useState<SchedulePreview | null>(null);
  const [result, setResult] = useState<{ undoId: string | null; duplicate: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    if (result) drafts.delete(question);
    else drafts.set(question, { context, reply, manual, picked });
  }, [context, manual, picked, question, reply, result]);
  const pending = useRef(false);
  const active = useRef(true);
  const parsed = timeAnswer(manual ? '' : reply, question.reference, context);
  const { day, period } = parsed;
  const range = manual ? picked : parsed.range;
  const endDay = range?.nextDay ? shiftDay(day, 1) : day;
  const invalid = !range?.start || !isValidDay(endDay)
    || (range.end && (range.nextDay ? range.end >= range.start : range.end <= range.start));
  const manualHint = invalid && picked.end
    ? (picked.nextDay ? '请核对次日结束时间' : '结束时间应晚于开始时间')
    : (picked.nextDay ? rangeText(picked) : '结束时间可选');
  const date = dayLabel(day).replace('星期', ' 周');

  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    if (conflict) form.current?.querySelector<HTMLButtonElement>('.time-prompt-actions button')?.focus({ preventScroll: true });
    else if (!result) form.current?.querySelector('input')?.focus({ preventScroll: true });
  }, [manual, conflict, result, paused]);

  useLayoutEffect(() => {
    if (!busy && error && !result) form.current?.querySelector('input')?.focus({ preventScroll: true });
  }, [busy, error, result]);

  function advance(value: TimeRange | null, nextDay = day) {
    setContext({ day: nextDay, period: value ? (value.start >= '13:00' ? '晚上' : '上午') : period, range: value });
    setReply('');
    setError('');
    replyField.current?.focus({ preventScroll: true });
  }

  function dismiss() {
    // Return to the sibling editor only for a user-initiated dismissal.
    const field = form.current?.closest('.agenda-bottom')?.querySelector<HTMLTextAreaElement>('.entry textarea');
    close();
    if (!question.finishCapture) queueMicrotask(() => {
      if (field?.isConnected) field.focus({ preventScroll: true });
    });
    if (!result) question.finishCapture?.();
  }

  useEffect(() => {
    if (!result || busy || error) return;
    const timer = window.setTimeout(close, 8000);
    return () => window.clearTimeout(timer);
  }, [result, busy, error, close]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (composing.current) return;
    if (!manual && parsed.partial && !pending.current) { advance(null); return; }
    if (pending.current || invalid || !range || result && !result.undoId) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      if (result?.undoId) {
        await undoSchedule(result.undoId);
        dismiss();
        onChanged?.();
        return;
      }
      const preview = conflict ?? await previewSchedule({
        action: 'add', title, sourceId: id, sourceRev: rev,
        startMs: stamp(day, range.start), endMs: range.end ? stamp(endDay, range.end) : undefined,
      });
      if (!active.current) return;
      if (!conflict && preview.conflicts.length) {
        setConflict(preview);
        return;
      }
      const receipt = await confirmSchedule(preview.token);
      // A duplicate receipt doesn't link this second memo to the existing event.
      if (receipt.duplicate) {
        try { setAgendaIntent(id, { kind: 'note' }); }
        catch { /* The durable event and both original memos are still available. */ }
      }
      setResult(receipt);
      setConflict(null);
      onChanged?.();
      if (active.current) question.finishCapture?.();
    } catch (cause) {
      setConflict(null);
      setError(result ? '未能撤销，请在日程中核对。' : cause === 'stale_revision'
        ? '备忘或日程有变化，请核对后再试。' : '未能加入日程，原文已保存。请重试。');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function toggleManual() {
    if (!manual) {
      setPicked(range ?? { start: '', end: '' });
      advance(range);
    } else {
      advance(picked.start ? picked : null);
    }
    setManual(!manual);
    setError('');
  }

  function defer() {
    if (question.finishCapture || result || conflict) { dismiss(); return; }
    const field = form.current?.closest('.agenda-bottom')?.querySelector<HTMLTextAreaElement>('.entry textarea');
    pause(true);
    queueMicrotask(() => field?.focus({ preventScroll: true }));
  }
  if (paused) return <button type="button" className="button subtle time-resume"
    onClick={() => pause(false)}>继续补充时间 · {title}</button>;

  const prompt = range?.start ? title + ' · 确认时间'
    : /^(?:上班|上课|开会|值班|加班|面试|答辩|考试)$/.test(title) ? '几点' + title + '？' : title + '几点开始？';
  return (
    <form ref={form} className="time-prompt" aria-label="补充日程时间" onSubmit={submit}
      onInvalid={event => fieldError(event, setError)}
      data-receipt={!!result} aria-busy={busy}
      onKeyDown={(event) => {
        if (event.defaultPrevented) return;
        if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
          if (event.key === 'Escape' || event.key === 'Enter') event.stopPropagation();
          return;
        }
        if (event.key === 'Enter' && (event.repeat || busy)) { event.preventDefault(); return; }
        if (event.key === 'Escape' && !busy) { event.preventDefault(); defer(); }
      }}>
      {!result && <div className="time-source">
        <span title={question.original}>{question.original}</span>
        {!question.finishCapture && <button type="button" className="button subtle" disabled={busy} onClick={defer}>另记一条</button>}
      </div>}
      <div className="time-prompt-head">
        <strong role="status">{result ? (result.duplicate ? '日程中已有这项安排' : '已加入日程')
          : conflict ? date + ' · 时间冲突' : date + (range?.start ? '' : period) + '，' + prompt}</strong>
        {result?.undoId && <button type="submit" className="button subtle" disabled={busy}><Undo2 size={14} />撤销</button>}
        <button type="button" className="icon-button" aria-label={result ? '关闭' : '稍后补充'} title={result ? '关闭' : '稍后补充'}
          disabled={busy} onClick={dismiss}><X size={16} /></button>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      {!result && (conflict ? <>
        <div className="time-comparison" role="group" aria-label={date}>
          {[conflict.after, ...conflict.conflicts].map((item, index) => (
            <p key={item.id}><span>{index === 0 ? '新增' : '已有'}</span>
              <time>{timeRange(item, day)}</time><strong>{item.title}</strong></p>
          ))}
        </div>
        <div className="time-prompt-actions">
          <button className="button subtle" type="button" disabled={busy} onClick={() => {
            setConflict(null);
            advance(range ?? null);
            if (range) setPicked(range);
            setManual(true);
          }}>改时间</button>
          <button className="button primary" type="submit" disabled={busy}>仍然加入</button>
        </div>
      </> : <>
        <div className="time-prompt-controls">
          <DayPicker field="日程日期" day={day} today={localDay()} disabled={busy} onChange={(next) => {
            advance(range ?? null, next);
          }} />
          {manual ? <>
            <TimeField required aria-label="开始时间" value={picked.start} disabled={busy}
              onChange={(value) => { setError(''); setPicked({ ...picked, start: value }); }} />
            <span>{picked.nextDay ? '至次日' : '至'}</span>
            <TimeField aria-label="结束时间（选填）" value={picked.end} disabled={busy}
              onChange={(value) => { setError(''); setPicked(value ? { ...picked, end: value } : { start: picked.start, end: '' }); }} />
          </> : (
            <input ref={replyField} type="text" aria-label="补充时间" autoComplete="off" spellCheck={false} maxLength={50}
              onCompositionStart={() => { composing.current = true; }}
              onCompositionEnd={() => { composing.current = false; }}
              onBlur={() => { composing.current = false; }}
              placeholder={context.range ? '到十点，或推迟半小时' : period ? '六点，或 6 到 10' : '几点开始？'} value={reply} readOnly={busy}
              onChange={(event) => { setError(''); setReply(event.target.value); }} />
          )}
          <button type="button" className="icon-button" disabled={busy} onClick={toggleManual}
            aria-label={manual ? '输入时间' : '手选时间'} title={manual ? '输入时间' : '手选时间'}>
            {manual ? <Keyboard size={16} /> : <Clock3 size={16} />}
          </button>
        </div>
        {!manual && parsed.options ? <div className="time-options">
          <span role="status">{parsed.hint}</span>
          {parsed.options.map(option => <button type="button" className="button subtle" key={option.start}
            onClick={() => advance(option)}>{rangeText(option)}</button>)}
        </div> : <div className="time-prompt-actions">
          <span aria-live="polite" data-parsed={!manual && !!range || undefined}>{manual ? manualHint
            : range ? rangeText(range) : parsed.hint ?? '原文已保存'}</span>
          {!manual && range && reply && <button className="button subtle" type="button" disabled={busy}
            onClick={() => advance(range)}>再补充</button>}
          <button className="button primary" type="submit" disabled={busy || (!!invalid && !parsed.partial)}>
            {busy ? '正在核对…' : parsed.partial ? '继续' : '加入日程'}
          </button>
        </div>}
      </>)}
    </form>
  );
}
