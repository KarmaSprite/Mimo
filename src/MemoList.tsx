import { FileImage, FileText, Pin, Search, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { maskPreview, memoTitle } from './memoUi';
import { listMemos, watchMemos, type Memo, type Scope } from './memos';

const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });
const blank = { scope: '', query: '', memos: [] as Memo[], error: false };

export type MemoChange = Parameters<Parameters<typeof watchMemos>[0]>[0];

export function useMemoCollection(scope: Scope, query: string, enabled: boolean, onChange: (change: MemoChange) => void, showList = true) {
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

    // Keep the current list mounted across a hide so its scroller and
    // keyboard anchor survive. Discard it when leaving the list page.
    const wake = () => {
      if (document.hidden) generation.current += 1;
      else refresh();
    };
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
    if (!enabled || !showList) {
      setResult(blank);
      return;
    }
    if (document.hidden) return;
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
  }, [enabled, scope, query, version, showList]);

  const ready = enabled && showList && result.scope === scope && result.query === query;
  return { ready, error: ready && result.error, memos: ready ? result.memos : [], refresh };
}

export function SearchField({ query, onQuery }: { query: string; onQuery: (query: string) => void }) {
  // Keep unfinished IME syllables local so results and selection stay in place.
  const [composition, setComposition] = useState<string | null>(null);
  return (
    <div className="search-field" role="search">
      <Search aria-hidden="true" size={16} />
      <input type="search" aria-label="搜索备忘" placeholder="搜索备忘…" value={composition ?? query} spellCheck={false}
        onCompositionStart={event => setComposition(event.currentTarget.value)}
        onCompositionEnd={event => {
          setComposition(null);
          onQuery(event.currentTarget.value);
        }}
        onBlur={() => setComposition(null)}
        onChange={event => {
          if (composition != null) setComposition(event.currentTarget.value);
          else onQuery(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (composition != null) return;
          if (event.key === 'Escape' && query) {
            event.preventDefault();
            event.stopPropagation();
            onQuery('');
          }
          if (event.key === 'ArrowDown' || event.key === 'Enter') {
            event.preventDefault();
            if (event.repeat) return;
            const aside = event.currentTarget.closest('aside');
            const first = aside?.querySelector<HTMLButtonElement>('.memo-row[tabindex="0"]') ??
              aside?.querySelector<HTMLButtonElement>('.memo-row');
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
  const list = useRef<HTMLUListElement>(null);
  const [viewport, setViewport] = useState({ top: 0, count: 12 });
  const [focused, setFocused] = useState<string | null>(null);
  const pendingFocus = useRef<number | null>(null);
  const stride = compact ? 42 : 74;
  const length = memos.length;
  const windowed = length > 64;
  const top = Math.min(viewport.top, Math.max(0, length - viewport.count));
  const first = windowed ? Math.max(0, top - 6) : 0;
  const until = windowed ? Math.min(length, top + viewport.count + 6) : length;
  const indexes = Array.from({length: until - first}, (_, offset) => first + offset);
  // Keep the keyboard target mounted even while scrolling with the mouse.
  const active = windowed && focused ? memos.findIndex(item => item.id === focused) : -1;
  if (active >= 0 && active < first) indexes.unshift(active);
  if (active >= until) indexes.push(active);

  useLayoutEffect(() => {
    const node = list.current;
    if (!windowed || !node) return;
    let parent = node.parentElement;
    while (parent && !/auto|scroll/.test(getComputedStyle(parent).overflowY)) parent = parent.parentElement;
    const scroller = parent ?? node.parentElement!;
    const update = () => {
      const offset = scroller.getBoundingClientRect().top - node.getBoundingClientRect().top;
      const top = Math.max(0, Math.floor(offset / stride));
      const count = Math.ceil((scroller.clientHeight || 600) / stride) + 1;
      setViewport(old => old.top === top && old.count === count ? old : {top, count});
    };
    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(scroller);
    scroller.addEventListener('scroll', update, { passive: true });
    return () => {
      observer?.disconnect();
      scroller.removeEventListener('scroll', update);
    };
  }, [windowed, stride, length]);

  useLayoutEffect(() => {
    if (pendingFocus.current === null) return;
    const row = list.current?.querySelector<HTMLButtonElement>('[data-index="' + pendingFocus.current + '"]');
    pendingFocus.current = null;
    row?.focus();
    row?.scrollIntoView?.({block:'nearest'});
  });

  if (length === 0) return <div className="list-empty" role="status">{empty}</div>;

  return (
    <ul ref={list} style={windowed ? {position:'relative', height: length * stride, display:'block'} : undefined}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null); }}
      className={`memo-list${compact ? ' compact-list' : ''}`} aria-label="备忘结果" onKeyDown={(event) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape') {
        const field = event.currentTarget.closest('aside')?.querySelector<HTMLInputElement>('input[type=search]');
        if (field) { event.preventDefault(); field.focus(); }
        return;
      }
      const n = Number((event.target as HTMLButtonElement).dataset.index);
      if (!Number.isInteger(n)) return;
      const moves: Record<string, number> = { ArrowDown: n + 1, ArrowUp: n - 1, Home: 0, End: length - 1,
        PageUp: n - viewport.count + 1, PageDown: n + viewport.count - 1 };
      if (!Object.hasOwn(moves, event.key)) return;
      event.preventDefault();
      const index = Math.max(0, Math.min(length - 1, moves[event.key]));
      const row = event.currentTarget.querySelector<HTMLButtonElement>('[data-index="' + index + '"]');
      if (row) row.focus();
      else {
        pendingFocus.current = index;
        setViewport(old => ({ ...old, top:index }));
      }
    }}>
      {indexes.map(index => {
        const memo = memos[index];
        const title = memoTitle(memo);
        const snippet = memo.masked ? '' : memo.plain.trim().slice(0, 120);
        return (
          <li key={memo.id} aria-posinset={index + 1} aria-setsize={length}
            style={windowed ? {position:'absolute', insetInline:0, top:index * stride} : undefined}>
            <button type="button" className="memo-row" data-index={index}
              style={windowed ? {height:stride - (compact ? 1 : 3)} : undefined}
              tabIndex={windowed && index !== (active >= 0 ? active : top) ? -1 : 0}
              onFocus={() => { if (windowed) setFocused(memo.id); }} data-masked={memo.masked || undefined}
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
