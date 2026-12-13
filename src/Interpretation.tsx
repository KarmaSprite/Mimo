import { CalendarDays, Check, RotateCcw, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  analyze, confirmSuggestion, preview, undoSuggestion,
  type Analysis, type Entry, type Proposal, type Receipt, type Review,
} from './understanding';
import { readProfile } from './welcomeProfile';
import type { MemoChange } from './MemoList';

const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h23',
});

export function todayReference() {
  return calendar.format(new Date());
}

export function validReference(value: string) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function ReferenceDate({ value, onChange, disabled }: { value: string; onChange: (value: string) => void; disabled?: boolean }) {
  return (
    <label className="reference-date">
      <CalendarDays size={15} aria-hidden="true" />
      <span>参考日</span>
      <input type="date" aria-label="参考日" min="2000-01-01" max="2099-12-31" aria-invalid={!validReference(value)} value={value} disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.value)} />
    </label>
  );
}

interface PreviewInput {
  text: string;
  reference: string;
  selected: boolean;
  revision: number;
}

export function useLocalPreview({ text, reference, selected, revision }: PreviewInput, enabled: boolean) {
  const [result, setResult] = useState<(PreviewInput & { review: Review | null }) | null>(null);
  const ready = enabled && Boolean(text.trim()) && validReference(reference);

  useEffect(() => {
    if (!ready) return;
    let current = true;
    const timer = window.setTimeout(() => {
      const publish = (review: Review | null) => {
        if (current) setResult({ text, reference, selected, revision, review });
      };
      void preview(text, reference, selected).then(publish, () => publish(null));
    }, 500);

    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [ready, text, reference, selected, revision]);

  const sameInput = result?.text === text && result.reference === reference && result.selected === selected && result.revision === revision;
  return ready && sameInput ? result.review : null;
}

interface Applied {
  receipt: Receipt;
  label: string;
  undone: boolean;
  error: string;
}

interface ReviewState {
  input: Analysis;
  pending: boolean;
  task: string | null;
  review: Review | null;
  applied: Applied[];
  failures: Record<string, string>;
  error: string;
}

function issueText(issue: string) {
  switch (issue) {
    case 'stale_revision': return '原文或事项已有新版本，请打开最新版本重新整理。';
    case 'conflict': return '与已有安排冲突，未修改事项。';
    case 'private': case 'masked': return '备忘已开启遮挡。';
    case 'expired': return '这条建议已过期。';
    case 'not_found': return '找不到这条原文或事项。';
    default: return '';
  }
}

function failCopy(error: unknown, action: 'analyze' | 'confirm' | 'undo') {
  const known = typeof error === 'string' ? issueText(error) : '';
  if (known) return known;
  if (action === 'undo') return '暂时无法撤销，事项仍保持当前状态。';
  return action === 'confirm' ? '这条建议无法确认，原文已保留。' : '暂时无法整理，原文已保留。';
}

export function useReview() {
  const [state, setState] = useState<ReviewState | null>(null);
  const current = useRef<ReviewState | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current += 1; };
  }, []);

  const publish = useCallback((next: ReviewState | null) => {
    if (!mounted.current) return;
    current.current = next;
    setState(next);
  }, []);

  const clear = useCallback(() => {
    generation.current += 1;
    if (current.current) publish(null);
  }, [publish]);

  const clearPending = useCallback((memoId?: string) => {
    if (current.current?.pending && (!memoId || current.current.input.id === memoId)) clear();
  }, [clear]);

  const clearFor = useCallback((memoId: string) => {
    if (current.current?.input.id === memoId) clear();
  }, [clear]);

  const invalidate = useCallback((change: MemoChange, own: string) => {
    const active = current.current;
    if (!active) return;
    if (change.masked || change.source !== own || (active.input.id === change.id && active.input.rev !== change.rev)) clear();
  }, [clear]);

  const begin = useCallback((request: Analysis) => {
    const active = current.current;
    if (!validReference(request.reference) || !mounted.current) return;
    if (active?.pending && active.input.id === request.id && active.input.rev === request.rev &&
      active.input.trigger === request.trigger && active.input.reference === request.reference) return;
    const attempt = ++generation.current;
    const started = { input: request, pending: true, task: null, review: null, applied: [], failures: {}, error: '' };
    publish(started);
    void analyze(request).then((review) => {
      if (attempt !== generation.current) return;
      if (!review) {
        publish({ ...started, pending: false, error: '暂时无法整理，原文已保留。' });
        return;
      }
      const applied = review.receipt ? [{
        receipt: review.receipt, label: request.trigger === 'edit' ? '已自动同步事项' : '已自动新增事项', undone: false, error: '',
      }] : [];
      publish({ ...started, pending: false, review, applied });
    }, (error) => {
      if (attempt === generation.current) publish({ ...started, pending: false, error: failCopy(error, 'analyze') });
    });
  }, [publish]);

  function skip(token: string) {
    const active = current.current;
    if (active?.review && !active.task) publish({ ...active, review: { ...active.review, items: active.review.items.filter((item) => item.token !== token) } });
  }

  function close() {
    const active = current.current;
    if (active?.task) return;
    if (!active?.applied.some((result) => result.receipt.undoId && !result.undone)) clear();
    else publish({ ...active, review: null, error: '' });
  }

  async function accept(token: string) {
    const active = current.current;
    const item = active?.review?.items.find((suggestion) => suggestion.token === token);
    if (!active?.review || active.task || !item || item.blocked || active.failures[token]) return;
    const attempt = generation.current;
    publish({ ...active, task: token });
    try {
      const receipt = await confirmSuggestion(token);
      if (attempt !== generation.current) return;
      publish({
        ...active, task: null, review: { ...active.review, items: active.review.items.filter((candidate) => candidate.token !== token) },
        applied: [...active.applied, { receipt, label: '已确认事项', undone: false, error: '' }],
      });
    } catch (error) {
      if (attempt !== generation.current) return;
      if (error === 'stale_revision' || error === 'private' || error === 'masked') {
        publish({ ...active, review: null, task: null, applied: [], error: failCopy(error, 'confirm') });
      } else {
        publish({ ...active, task: null, failures: { ...active.failures, [token]: failCopy(error, 'confirm') } });
      }
    }
  }

  async function undo(index: number) {
    const active = current.current;
    const result = active?.applied[index];
    const undoId = result?.receipt.undoId;
    if (!active || active.task || !undoId || result.undone) return;
    const attempt = generation.current;
    publish({ ...active, task: undoId });
    let next: Applied;
    try {
      await undoSuggestion(undoId);
      next = { ...result, undone: true, error: '' };
    } catch (error) {
      next = { ...result, error: failCopy(error, 'undo') };
    }
    if (attempt !== generation.current) return;
    publish({ ...active, task: null, applied: active.applied.map((item, itemIndex) => itemIndex === index ? next : item) });
  }

  return { state, begin, clear, clearPending, clearFor, invalidate, close, accept, skip, undo };
}

export type ReviewController = ReturnType<typeof useReview>;

const intentNames: Record<Proposal['intent'], string> = { add: '新增', change: '更正', cancel: '取消事项', link: '关联' };

function proposalTime(value: Proposal, masked = false) {
  let resolved = value.day;
  if (value.startMs !== null) {
    resolved = clock.format(value.startMs);
    if (value.endMs !== null) resolved += ` – ${clock.format(value.endMs)}`;
  } else if (value.dueMs !== null) {
    resolved = `${clock.format(value.dueMs)} 前`;
  }
  if (masked) return resolved ?? '';
  return [...new Set([resolved, value.timeText, value.minutes === null ? null : `${value.minutes} 分钟`].filter(Boolean))].join(' · ');
}

function ProposalDetails({ value, previous }: { value: Proposal; previous: Entry | null }) {
  const time = proposalTime(value);
  return (
    <>
      <h4>{value.title}</h4>
      {(time || value.place) && <p className="proposal-meta">{[time, value.place].filter(Boolean).join(' · ')}</p>}
      {previous && (
        <p className="proposal-meta">原安排 {previous.masked ? '忙碌' : (
          [previous.value.title, proposalTime(previous.value), previous.value.place].filter(Boolean).join(' · ')
        )}</p>
      )}
      {value.issues.length > 0 && <ul className="proposal-issues">{value.issues.map((issue, index) => <li key={index}>{issueText(issue) || issue}</li>)}</ul>}
      {value.evidence && <details className="proposal-evidence"><summary>原文证据</summary><blockquote>{value.evidence}</blockquote></details>}
    </>
  );
}

function QueryResults({ review, onSource }: { review: Review; onSource: (id: string) => void }) {
  if (!review.queryDay && !review.results.length) return null;
  return (
    <div className="local-results">
      <h4>{review.queryDay ? `${review.queryDay} 的安排` : '本地查询结果'}</h4>
      {review.results.length === 0 && <p>没有已确认的安排。</p>}
      {review.results.map((entry) => (
        <div className="local-result" key={entry.id}>
          <div><strong>{entry.masked ? '忙碌' : entry.value.title}</strong>
            <p>{proposalTime(entry.value, entry.masked)}</p></div>
          {!entry.masked && entry.sourceId && <button type="button" className="button subtle" onClick={() => onSource(entry.sourceId!)}>查看来源</button>}
        </div>
      ))}
    </div>
  );
}

function subscribeProfile(refresh: () => void) {
  window.addEventListener('storage', refresh);
  window.addEventListener('mimo-profile', refresh);
  return () => {
    window.removeEventListener('storage', refresh);
    window.removeEventListener('mimo-profile', refresh);
  };
}

function Question({ text }: { text: string }) {
  const mode = useSyncExternalStore(subscribeProfile, () => readProfile()?.questions ?? 'smart');
  if (mode === 'quiet') return <details className="proposal-question"><summary>有一处待核对</summary>{text}</details>;
  return <>
    <p className="proposal-question">{text}</p>
    {mode === 'detail' && <details className="proposal-meta">
      <summary>如何补充信息</summary>对照原文确认通知日期、时间和地点。可以修改原文或参考日后再整理。
    </details>}
  </>;
}

export function PreviewPanel({ review, onSource }: { review: Review | null; onSource: (id: string) => void }) {
  if (!review || (!review.items.length && !review.results.length && !review.queryDay && !review.question)) return null;
  return (
    <section className="interpretation-panel" aria-label="本地预览">
      <header><Sparkles size={15} /><h3>本地预览</h3></header>
      {review.question && <Question text={review.question} />}
      <QueryResults review={review} onSource={onSource} />
      {review.items.length > 0 && <p className="proposal-meta">保存原文后可逐项确认。</p>}
      {review.items.map((item, index) => <article className="proposal-card" key={index}><ProposalDetails value={item.value} previous={item.previous} /></article>)}
    </section>
  );
}

export function ReviewPanel({ controller, onSource, previousMemo = false }: {
  controller: ReviewController;
  onSource: (id: string) => void;
  previousMemo?: boolean;
}) {
  const { state } = controller;
  if (!state) return null;
  const review = state.review;
  const display = state.pending || state.error || state.applied.length ||
    (review && (review.notice || review.question || review.items.length || review.results.length || review.queryDay));
  if (!display) return null;

  return (
    <section className="interpretation-panel" aria-label="整理建议">
      <header><Sparkles size={15} /><h3>{previousMemo ? '上条备忘的整理建议' : '整理建议'}</h3>
        {state.pending && <button type="button" className="icon-button" aria-label="收起整理" title="收起整理" onClick={controller.clear}><X size={16} /></button>}
      </header>
      {state.pending && <p role="status">原文已保存，正在整理…</p>}
      {state.error && <p className="error-text" role="status">{state.error}</p>}
      {review && <>
        {review.notice && <p className="proposal-meta">{review.notice}</p>}
        {review.question && <Question text={review.question} />}
        <QueryResults review={review} onSource={onSource} />
        {review.items.map((item) => (
          <article className="proposal-card" key={item.token}>
            <p className="proposal-kind">{intentNames[item.value.intent]}</p>
            <ProposalDetails value={item.value} previous={item.previous} />
            {state.failures[item.token] && <p className="error-text" role="status">{state.failures[item.token]}</p>}
            <div className="proposal-actions">
              <button type="button" className="button subtle" disabled={Boolean(state.task)} onClick={() => controller.skip(item.token)}>跳过</button>
              {item.blocked ? <span className="proposal-meta">待核对</span> : (
                <button type="button" className="button primary" disabled={Boolean(state.task) || Boolean(state.failures[item.token])}
                  onClick={() => void controller.accept(item.token)}><Check size={14} />确认此项</button>
              )}
            </div>
          </article>
        ))}
      </>}
      {state.applied.map((item, index) => (
        <div className="applied-suggestion" key={`${item.receipt.itemId}-${index}`}>
          <span role="status">{item.undone ? '已撤销此项' : item.receipt.duplicate ? '已有相同事项，已保留原事项' : item.label}</span>
          {item.receipt.undoId && !item.undone && (
            <button type="button" className="button subtle" disabled={Boolean(state.task)} onClick={() => void controller.undo(index)}><RotateCcw size={14} />撤销</button>
          )}
          {item.error && <p className="error-text" role="status">{item.error}</p>}
        </div>
      ))}
      {!state.pending && (review || state.error) && <div className="proposal-actions">
        <button type="button" className="button subtle" disabled={Boolean(state.task)} onClick={controller.close}>
          {state.applied.length || state.error ? '收起整理' : '仅保留原文'}
        </button>
      </div>}
    </section>
  );
}
