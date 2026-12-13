import { FileImage, FileText, Pin, Search } from 'lucide-react';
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

    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      stop?.();
      window.removeEventListener('focus', refresh);
    };
  }, [enabled, refresh]);

  useEffect(() => {
    if (!enabled) return;
    const attempt = ++generation.current;
    const timer = window.setTimeout(async () => {
      try {
        const memos = await listMemos(scope, query);
        if (attempt !== generation.current) return;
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
    <label className="search-field">
      <Search aria-hidden="true" size={16} />
      <input type="search" aria-label="搜索备忘" placeholder="搜索备忘…" value={query} spellCheck={false} onChange={(event) => onQuery(event.currentTarget.value)} />
    </label>
  );
}

export function MemoList({ memos, selectedId, onSelect, empty, compact = false }: {
  memos: Memo[];
  selectedId: string | null;
  onSelect: (memo: Memo) => void;
  empty: ReactNode;
  compact?: boolean;
}) {
  if (memos.length === 0) return <div className="list-empty">{empty}</div>;

  return (
    <ul className={`memo-list${compact ? ' compact-list' : ''}`}>
      {memos.map((memo) => {
        const title = memoTitle(memo);
        const snippet = memo.masked ? '' : memo.plain.trim().slice(0, 120);
        return (
          <li key={memo.id}>
            <button type="button" className="memo-row" aria-current={memo.id === selectedId || undefined} onClick={() => onSelect(memo)}>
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
