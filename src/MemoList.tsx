import { FileImage, FileText, Pin, Search, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { maskPreview, memoTitle } from './memoUi';
import { listMemos, watchMemos, type Memo, type Scope } from './memos';

const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });
const blank = { scope: '', query: '', memos: [] as Memo[], error: false };

export type MemoChange = Parameters<Parameters<typeof watchMemos>[0]>[0];

export function useMemoCollection(scope: Scope, query: string, enabled: boolean, onChange: (change: MemoChange) => void) {
  const [result, setResult] = useState(blank);
  const [version, setVersion] = useState(0);
  const generation = useRef(0);
  const notify = useRef(onChange);

  useEffect(() => { notify.current = onChange; }, [onChange]);

  const refresh = useCallback(() => {
    generation.current += 1;
    setVersion((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let stop: (() => void) | undefined;

    void watchMemos((change) => {
      if (disposed) return;
      if (change.masked) setResult((previous) => ({
        ...previous,
        memos: previous.memos.map((memo) => memo.id === change.id ? maskPreview(memo) : memo),
      }));
      notify.current(change);
      refresh();
    }).then((unsubscribe) => {
      if (disposed) unsubscribe();
      else {
        stop = unsubscribe;
        refresh();
      }
    }).catch(() => { /* A focus refresh also covers a temporarily unavailable listener. */ });

    const wake = () => { if (!document.hidden) refresh(); };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    return () => {
      disposed = true;
      stop?.();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
    };
  }, [enabled, refresh]);

  useEffect(() => {
    // Keep the masking subscription and editor invalidation active even
    // when the host is hidden. Only the full collection read can wait.
    if (!enabled || document.hidden) return;
    const attempt = ++generation.current;
    const timer = window.setTimeout(async () => {
      if (document.hidden) return;
      try {
        const memos = await listMemos(scope, query);
        if (attempt !== generation.current || document.hidden) return;
        setResult({ scope, query, memos, error: false });
      } catch {
        if (attempt !== generation.current) return;
        setResult({ scope, query, memos: [], error: true });
      }
    }, query ? 120 : 0);

    return () => {
      generation.current += 1;
      window.clearTimeout(timer);
    };
  }, [enabled, scope, query, version]);

  const ready = result.scope === scope && result.query === query;
  return { ready, error: ready && result.error, memos: ready ? result.memos : [], refresh };
}

export function SearchField({ query, onQuery }: { query: string; onQuery: (query: string) => void }) {
  return (
    <div className="search-field">
      <Search aria-hidden="true" size={16} />
      <input type="search" aria-label="搜索备忘" placeholder="搜索备忘…" value={query} spellCheck={false} onChange={(event) => onQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape' && query) {
            event.preventDefault();
            event.stopPropagation();
            onQuery('');
          }
          if (event.key === 'ArrowDown' || event.key === 'Enter') {
            event.preventDefault();
            if (event.repeat) return;
            const first = event.currentTarget.closest('aside')?.querySelector<HTMLButtonElement>('.memo-row');
            first?.focus();
            if (event.key === 'Enter') first?.click();
          }
        }} />
      {query && <button type="button" className="icon-button" aria-label="清空搜索" onClick={(event) => {
        event.currentTarget.parentElement?.querySelector('input')?.focus();
        onQuery('');
      }}><X size={15}/></button>}
    </div>
  );
}

export function MemoList({ memos, selectedId, onSelect, empty, compact = false }: {
  memos: Memo[];
  selectedId: string | null;
  onSelect: (memo: Memo) => void;
  empty: ReactNode;
  compact?: boolean;
}) {
  if (memos.length === 0) return <div className="list-empty" role="status">{empty}</div>;

  return (
    <ul className={`memo-list${compact ? ' compact-list' : ''}`} aria-label="备忘结果" onKeyDown={(event) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape') {
        const field = event.currentTarget.closest('aside')?.querySelector<HTMLInputElement>('input[type=search]');
        if (field) { event.preventDefault(); field.focus(); }
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.memo-row')];
      const n = rows.indexOf(event.target as HTMLButtonElement);
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 :
        Math.min(rows.length - 1, Math.max(0, n + (event.key === 'ArrowDown' ? 1 : -1)));
      rows[index]?.focus();
    }}>
      {memos.map((memo) => {
        const title = memoTitle(memo);
        const snippet = memo.masked ? '' : memo.plain.trim().slice(0, 120);
        return (
          <li key={memo.id}>
            <button type="button" className="memo-row" data-masked={memo.masked || undefined}
              aria-current={memo.id === selectedId || undefined} onClick={() => onSelect(memo)}>
              <span className="row-symbol" aria-hidden="true">
                {memo.pinned ? <Pin size={15} /> : memo.attachments.length > 0 ? <FileImage size={16} /> : <FileText size={16} />}
              </span>
              <span className="row-copy">
                <span className="row-title">{title}</span>
                {!compact && snippet !== title && snippet && <span className="row-snippet">{snippet}</span>}
              </span>
              <span className="row-date">{dateFormat.format(memo.updatedMs)}{memo.pinned && <span className="sr-only"> 已置顶</span>}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
