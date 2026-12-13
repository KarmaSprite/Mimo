import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { todayReference, validReference } from './Interpretation';
import { textDocument } from './memoUi';
import { saveMemo, type Memo, type Save } from './memos';

export type MemoDraft = Pick<Save, 'title' | 'plain' | 'body' | 'images' | 'selected'> & { requestId: string | null; reference: string };
export type DraftReview = { reference: string; selected: boolean };
type Status = 'saved' | 'editing' | 'saving' | 'failed';

export function useMemoDraft(initial: Memo, onSaved: (memo: Memo, review: DraftReview | null) => void) {
  const [draft, setDraft] = useState<MemoDraft>(() => ({
    title: initial.title, plain: initial.plain, body: initial.body ?? textDocument(initial.plain), images: [], selected: false, requestId: null,
    reference: initial.reference && validReference(initial.reference) ? initial.reference : todayReference(),
  }));
  const [status, setStatus] = useState<Status>('saved');
  const [error, setError] = useState<unknown>(null);
  const current = useRef(draft);
  const saved = useRef(initial);
  const running = useRef<Promise<boolean> | null>(null);
  const attempted = useRef<{ id: string; reference?: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const composing = useRef(false);
  const mounted = useRef(true);
  const onPersisted = useRef(onSaved);
  useLayoutEffect(() => { onPersisted.current = onSaved; }, [onSaved]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; clearTimeout(timer.current); };
  }, []);

  const replace = useCallback((value: MemoDraft) => {
    current.current = value;
    setDraft(value);
  }, []);

  const flush = useCallback(function flush(expectedId?: string, referenceToSave?: string): Promise<boolean> {
    const snapshot = current.current;
    if (!mounted.current || composing.current || (referenceToSave && snapshot.reference !== referenceToSave) ||
      (expectedId && snapshot.requestId !== expectedId)) return Promise.resolve(false);
    if (!expectedId) clearTimeout(timer.current);
    if (running.current) return running.current.then((ok) => ok ? flush(expectedId, referenceToSave) : false);
    if (!snapshot.requestId && (!referenceToSave || referenceToSave === saved.current.reference)) return Promise.resolve(true);
    if (!snapshot.title.trim() && !snapshot.plain.trim() && snapshot.images.length === 0 && saved.current.attachments.length === 0) {
      setError('empty_memo');
      setStatus('failed');
      return Promise.resolve(false);
    }

    const reference = validReference(snapshot.reference) ? snapshot.reference : undefined;
    const previous = attempted.current;
    const sameAttempt = previous?.id !== snapshot.requestId || previous.reference === reference;
    const requestId = snapshot.requestId && sameAttempt ? snapshot.requestId : crypto.randomUUID();
    if (requestId !== snapshot.requestId) replace({ ...snapshot, requestId });
    attempted.current = { id: requestId, reference };

    setStatus('saving');
    setError(null);
    const task = saveMemo({
      ...snapshot, requestId, reference, id: saved.current.id, expectedRevision: saved.current.rev,
    }).then((persisted) => {
      if (!mounted.current) return false;
      const pending = current.current;
      saved.current = persisted;
      const newerEdit = pending.requestId !== requestId;
      replace({
        ...pending,
        requestId: newerEdit ? pending.requestId : null,
        images: pending.images.filter((image) => !snapshot.images.includes(image)),
      });
      setStatus(newerEdit ? 'editing' : 'saved');
      const review = !newerEdit && !composing.current && pending.reference === reference && reference ?
        { reference, selected: snapshot.selected === true } : null;
      onPersisted.current(persisted, review);
      return true;
    }, (reason: unknown) => {
      if (!mounted.current) return false;
      setError(reason);
      setStatus('failed');
      return false;
    }).finally(() => { running.current = null; });

    running.current = task;
    return expectedId ? task : task.then((ok) => ok && current.current.requestId ? flush(undefined, referenceToSave) : ok);
  }, [replace]);

  function scheduleSave() {
    clearTimeout(timer.current);
    const { requestId } = current.current;
    if (requestId && !composing.current) timer.current = setTimeout(() => { void flush(requestId); }, 500);
  }

  function update(values: Partial<Pick<Save, 'title' | 'plain' | 'body' | 'images' | 'selected'>>) {
    replace({ ...current.current, ...values, requestId: crypto.randomUUID() });
    setStatus('editing');
    setError(null);
    scheduleSave();
  }

  function setComposing(value: boolean) {
    composing.current = value;
    scheduleSave();
  }

  function setReference(reference: string) {
    replace({ ...current.current, reference });
  }

  async function prepareAnalysis() {
    const { reference } = current.current;
    if (!validReference(reference) || !(await flush(undefined, reference)) || current.current.reference !== reference) return null;
    return { memo: saved.current, reference };
  }

  return {
    draft, status, error, flush: () => flush(), update, setComposing, setReference, prepareAnalysis,
    hasChanges: () => current.current.requestId !== null,
    snapshot: () => current.current.requestId ? current.current : null,
    currentMemo: () => saved.current,
    adopt: (memo: Memo) => {
      if (memo.rev >= saved.current.rev) saved.current = memo;
    },
  };
}
