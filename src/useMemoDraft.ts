import { useCallback, useEffect, useRef, useState } from 'react';
import { textDocument } from './memoUi';
import { saveMemo, type Memo, type Save } from './memos';

export type MemoDraft = Pick<Save, 'title' | 'plain' | 'body' | 'images'> & { requestId: string | null };
type Status = 'saved' | 'editing' | 'saving' | 'failed';

export function useMemoDraft(initial: Memo, onSaved: (memo: Memo) => void) {
  const [draft, setDraft] = useState<MemoDraft>(() => ({
    title: initial.title, plain: initial.plain, body: initial.body ?? textDocument(initial.plain), images: [], requestId: null,
  }));
  const [status, setStatus] = useState<Status>('saved');
  const [error, setError] = useState<unknown>(null);
  const current = useRef(draft);
  const saved = useRef(initial);
  const running = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onPersisted = useRef(onSaved);
  useEffect(() => { onPersisted.current = onSaved; }, [onSaved]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const replace = useCallback((value: MemoDraft) => {
    current.current = value;
    setDraft(value);
  }, []);

  const flush = useCallback(function flush(): Promise<boolean> {
    clearTimeout(timer.current);
    if (running.current) return running.current.then((ok) => ok ? flush() : false);
    const snapshot = current.current;
    if (!snapshot.requestId) return Promise.resolve(true);
    if (!snapshot.title.trim() && !snapshot.plain.trim() && snapshot.images.length === 0 && saved.current.attachments.length === 0) {
      setError('empty_memo');
      setStatus('failed');
      return Promise.resolve(false);
    }

    setStatus('saving');
    setError(null);
    const task = saveMemo({
      ...snapshot, requestId: snapshot.requestId, id: saved.current.id, expectedRevision: saved.current.rev,
    }).then((persisted) => {
      const pending = current.current;
      saved.current = persisted;
      const newerEdit = pending.requestId !== snapshot.requestId;
      replace({
        ...pending,
        requestId: newerEdit ? pending.requestId : null,
        images: pending.images.filter((image) => !snapshot.images.includes(image)),
      });
      setStatus(newerEdit ? 'editing' : 'saved');
      onPersisted.current(persisted);
      return true;
    }, (reason: unknown) => {
      setError(reason);
      setStatus('failed');
      return false;
    }).finally(() => { running.current = null; });

    running.current = task;
    return task.then((ok) => ok && current.current.requestId ? flush() : ok);
  }, [replace]);

  function update(values: Partial<Pick<Save, 'title' | 'plain' | 'body' | 'images'>>) {
    replace({ ...current.current, ...values, requestId: crypto.randomUUID() });
    setStatus('editing');
    setError(null);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush(); }, 500);
  }

  return {
    draft, status, error, flush, update,
    hasChanges: () => current.current.requestId !== null,
    snapshot: () => current.current.requestId ? current.current : null,
    currentMemo: () => saved.current,
    adopt: (memo: Memo) => {
      if (memo.rev >= saved.current.rev) saved.current = memo;
    },
  };
}
