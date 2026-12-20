import { Archive, ArchiveRestore, ArrowLeft, Ellipsis, Eye, EyeOff, Pin, PinOff, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { Attachments } from './Attachments';
import { CopyDraft, FilePicker, PendingImages } from './Composer';
import { ReferenceDate, ReviewPanel, validReference, type ReviewController } from './Interpretation';
import type { MemoChange } from './MemoList';
import { addImages, maskPreview, memoError } from './memoUi';
import { changeMemo, getMemo, type Action, type Memo } from './memos';
import { restoreArchived } from './agenda';
import { useMemoDraft, type DraftReview, type MemoDraft } from './useMemoDraft';

// Keep the editing engine out of startup, including the desktop widget.
const RichText = lazy(() => import('./RichText').then(({ RichText }) => ({ default: RichText })));

export interface MemoEditorHandle {
  flush(): Promise<boolean>;
  revoke(): void;
  changed(change: MemoChange): void;
}

interface EditingHandle {
  flush(): Promise<boolean>;
  hasChanges(): boolean;
  snapshot(): MemoDraft | null;
  currentMemo(): Memo;
  adopt(memo: Memo): void;
  prepareAnalysis(): Promise<{ memo: Memo; reference: string } | null>;
}

function EditingSurface({ memo, busy, recovering, onSaved, onReload, onDirty, surfaceRef, interpretation, onOrganize }: {
  memo: Memo;
  busy: boolean;
  recovering: boolean;
  onSaved: (memo: Memo, review: DraftReview | null) => void;
  onReload: () => void;
  onDirty: () => void;
  surfaceRef: Ref<EditingHandle>;
  interpretation: ReviewController;
  onOrganize: () => void;
}) {
  const controller = useMemoDraft(memo, onSaved);
  const { draft, status, error, flush, update, setComposing, setReference } = controller;
  const [fileError, setFileError] = useState('');
  const [confirmReload, setConfirmReload] = useState(false);
  const canEdit = memo.deletedMs === null;
  const editable = canEdit && !busy && !recovering;
  useImperativeHandle(surfaceRef, () => controller);

  function add(files: File[]) {
    const next = addImages(draft.images, files);
    setFileError(next.error);
    if (!next.error) revise({ images: next.images });
  }

  function revise(values: Parameters<typeof update>[0]) {
    if (!editable) return;
    onDirty();
    update(values);
  }

  return (
    <div className="editing-surface">
      {canEdit && !recovering && <div className="editor-interpret-actions">
        <ReferenceDate value={draft.reference} onChange={(value) => { onDirty(); setReference(value); }}
          disabled={busy || Boolean(interpretation.state?.task)} />
        <button type="button" className="button subtle"
          disabled={busy || Boolean(interpretation.state?.pending || interpretation.state?.task) || !validReference(draft.reference) || !draft.plain.trim()}
          onClick={onOrganize}><Sparkles size={16} />整理</button>
      </div>}
      <input
        className="title-input" aria-label="备忘标题" placeholder="添加标题" value={draft.title}
        readOnly={!editable} spellCheck={false} autoComplete="off"
        onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
        onChange={(event) => revise({ title: event.currentTarget.value })}
      />
      <Suspense fallback={<div role="status">正在打开正文…</div>}>
        <RichText initialBody={draft.body} editable={editable} onUpdate={(body, plain) => revise({ body, plain })} onFiles={add} onMaterial={() => revise({ selected: true })} onComposition={setComposing} />
      </Suspense>
      <Attachments memoId={memo.id} items={memo.attachments} />
      <PendingImages images={draft.images} disabled={busy || status === 'saving'} onRemove={(index) => {
        setFileError('');
        revise({ images: draft.images.filter((_, candidate) => candidate !== index) });
      }} />
      {(canEdit || status === 'failed') && (
        <footer className="edit-footer">
            {canEdit && <FilePicker onFiles={add} onError={setFileError} disabled={!editable || status === 'saving'} />}
          <div className="edit-feedback" aria-live="polite">
            {fileError && <span className="error-text">{fileError}</span>}
            {!fileError && status === 'saved' && '已保存到本机'}
            {!fileError && status === 'editing' && '等待保存…'}
            {!fileError && status === 'saving' && '正在保存…'}
            {status === 'failed' && <span className="error-text">{error === 'empty_memo' ? '备忘需要标题、正文或图片。' : memoError(error)}</span>}
          </div>
          {status === 'failed' && <CopyDraft text={[draft.title, draft.plain].filter(Boolean).join('\n')} />}
          {status === 'failed' && (error === 'stale_revision' || error === 'not_found' ? (
            <button type="button" className="button subtle" onClick={() => setConfirmReload(true)}>载入新版本</button>
          ) : <button type="button" className="button subtle" onClick={() => void flush()}>重试保存</button>)}
        </footer>
      )}
      {confirmReload && (
        <div className="confirm-panel" role="group" aria-label="确认载入新版本">
          <p>载入新版本会清除这次未保存的编辑。可先复制草稿。</p>
          <button type="button" className="button subtle" onClick={() => setConfirmReload(false)}>取消</button>
          <button type="button" className="button primary" onClick={onReload}>载入新版本</button>
        </div>
      )}
    </div>
  );
}

function useHiddenPreview(id: string, enabled: boolean) {
  const [peek, setPeek] = useState<Memo | null>(null);
  const [peekError, setPeekError] = useState(false);
  const access = useRef(0);
  const active = useRef(false);

  const revoke = useCallback(() => {
    access.current += 1;
    active.current = false;
    setPeek(null);
    setPeekError(false);
  }, []);
  const reveal = useCallback(() => {
    if (!enabled || active.current || !document.hasFocus() || document.visibilityState === 'hidden') return;
    const attempt = ++access.current;
    active.current = true;
    void getMemo(id, true).then((memo) => {
      if (attempt === access.current && document.hasFocus() && document.visibilityState !== 'hidden') setPeek(memo);
    }, () => {
      if (attempt === access.current) setPeekError(true);
    });
  }, [id, enabled]);

  useLayoutEffect(() => {
    if (!enabled) revoke();
  }, [enabled, revoke]);

  useEffect(() => {
    window.addEventListener('blur', revoke);
    document.addEventListener('visibilitychange', revoke);
    return () => {
      access.current += 1;
      active.current = false;
      window.removeEventListener('blur', revoke);
      document.removeEventListener('visibilitychange', revoke);
    };
  }, [revoke]);

  return { peek, peekError, reveal, revoke };
}

function HiddenContent({ peek, peekError, quick, holdingDraft }: {
  peek: Memo | null;
  peekError: boolean;
  quick: boolean;
  holdingDraft: boolean;
}) {
  return (
    <div className="hidden-content">
      <div className="hidden-heading">
        <h2>{peek ? peek.title.trim() || '备忘正文' : '已隐藏'}</h2>
      </div>
      {peek ? <div className="private-peek">{peek.plain || '没有正文文字。'}</div> : (
        <div className="masked-bars" aria-hidden="true"><span /><span /><span /></div>
      )}
      <p className="masked-description">
        {peekError ? '暂时无法查看。' : quick ? '仅悬停眼睛或按住空格时查看文字。' : '在悬浮快记中可以临时查看。'}
      </p>
      <p className="masked-description">只遮挡显示，本地文件仍为明文。</p>
      {holdingDraft && <p className="masked-description">这条备忘有未保存的编辑，解除遮挡后可处理。</p>}
    </div>
  );
}

const actionInfo = {
  pin: { label: '置顶', icon: Pin },
  unpin: { label: '取消置顶', icon: PinOff },
  archive: { label: '归档', icon: Archive },
  unarchive: { label: '恢复', icon: ArchiveRestore },
  trash: { label: '移到回收站', icon: Trash2 },
  restore: { label: '恢复', icon: RotateCcw },
  purge: { label: '彻底删除', icon: Trash2 },
};

type MenuAction = keyof typeof actionInfo;

export function MemoEditor({ id, quick = false, editorRef, onBack, backLabel = '返回列表', onSaved, onAction, interpretation, onSource }: {
  id: string;
  quick?: boolean;
  editorRef: Ref<MemoEditorHandle>;
  onBack: () => void;
  backLabel?: string;
  onSaved: (memo: Memo) => void;
  onAction: (action: Action, memo: Memo) => void;
  interpretation: ReviewController;
  onSource: (id: string) => void;
}) {
  const [entry, setEntry] = useState<{ memo: Memo; key: number } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [conceal, setConceal] = useState(false);
  const [recovery, setRecovery] = useState<MemoDraft | null>(null);
  const retained = useRef<MemoDraft | null>(null);
  const surface = useRef<EditingHandle>(null);
  const loadGeneration = useRef(0);
  const acting = useRef(false);
  const organizing = useRef(false);
  const masking = useRef(false);
  const pointerOverEye = useRef(false);
  const memo = entry?.memo;
  const { begin, clearFor } = interpretation;
  const { peek, peekError, reveal, revoke } = useHiddenPreview(id, quick && memo?.masked === true && !busy);

  const retainDraft = useCallback(() => {
    const snapshot = surface.current?.snapshot();
    if (!snapshot) return;
    retained.current = snapshot;
    setRecovery(snapshot);
  }, []);

  function discardRecovery() {
    retained.current = null;
    setRecovery(null);
  }

  const reload = useCallback(async (discardDraft = false) => {
    const attempt = ++loadGeneration.current;
    revoke();
    setLoadError('');
    try {
      const memo = await getMemo(id);
      if (attempt !== loadGeneration.current || (!memo.masked && !discardDraft && surface.current?.hasChanges())) return;
      if (memo.masked && !discardDraft) retainDraft();
      setEntry({ memo, key: attempt });
    } catch (error) {
      if (attempt !== loadGeneration.current || (!discardDraft && surface.current?.hasChanges())) return;
      setEntry(null);
      setLoadError(memoError(error));
    }
  }, [id, retainDraft, revoke]);

  useEffect(() => {
    void reload();
    return () => { loadGeneration.current += 1; };
  }, [reload]);

  useImperativeHandle(editorRef, () => ({
    flush: () => acting.current || retained.current ? Promise.resolve(false) : surface.current?.flush() ?? Promise.resolve(true),
    revoke,
    changed(change) {
      if (change.id !== id || change.source === (quick ? 'quick' : 'main')) return;
      if (change.masked) {
        revoke();
        clearFor(id);
        retainDraft();
        setEntry((previous) => previous && { ...previous, memo: maskPreview({ ...previous.memo, rev: change.rev }) });
        void reload();
      } else if (!surface.current?.hasChanges()) {
        void reload();
      }
    },
  }), [clearFor, id, quick, reload, retainDraft, revoke]);

  function saved(memo: Memo, review: DraftReview | null) {
    setEntry((previous) => {
      if (!previous || previous.memo.rev > memo.rev || previous.memo.masked) return previous;
      return { ...previous, memo };
    });
    onSaved(memo);
    if (review && !organizing.current && !masking.current && !retained.current) {
      startAnalysis(memo, 'edit', review.reference, review.selected);
    }
  }

  function startAnalysis(current: Memo, trigger: 'edit' | 'organize', reference: string, selected = false) {
    if (current.masked || current.deletedMs !== null || !current.plain.trim()) return;
    begin({ id: current.id, rev: current.rev, reference, trigger, actionId: crypto.randomUUID(), selected });
  }

  async function organize() {
    if (!memo || organizing.current || acting.current || retained.current || interpretation.state?.pending) return;
    organizing.current = true;
    try {
      const prepared = await surface.current?.prepareAnalysis();
      if (prepared && surface.current?.currentMemo() === prepared.memo && !retained.current && !masking.current) {
        startAnalysis(prepared.memo, 'organize', prepared.reference);
      }
    } finally {
      organizing.current = false;
    }
  }

  async function act(action: Action) {
    if (acting.current || !entry || (retained.current && action !== 'unmask')) return;
    acting.current = true;
    setActionError('');
    setBusy(true);
    if (action === 'mask') {
      masking.current = true;
      clearFor(id);
      setConceal(true);
    }
    try {
      if (surface.current && !(await surface.current.flush())) return;
      const current = surface.current?.currentMemo() ?? entry.memo;
      const result = action === 'unarchive' ? (await restoreArchived(current)).restored : await changeMemo(current, action);
      surface.current?.adopt(result);
      setEntry((previous) => {
        if (previous && previous.memo.rev > result.rev) return previous;
        return { memo: result, key: previous?.key ?? 0 };
      });
      setConfirm(false);
      onAction(action, result);
    } catch (error) {
      setActionError(memoError(error));
      if ((error === 'stale_revision' || error === 'not_found') && !surface.current?.hasChanges()) void reload();
    } finally {
      acting.current = false;
      masking.current = false;
      setBusy(false);
      setConceal(false);
    }
  }

  const actions: MenuAction[] = memo?.deletedMs != null ? ['restore', 'purge'] : [
    memo?.pinned ? 'unpin' : 'pin', memo?.archived ? 'unarchive' : 'archive', 'trash',
  ];

  return (
    <section className="memo-editor" aria-label="编辑备忘">
      <header className="editor-header">
        <button type="button" className="button subtle back-button" onClick={onBack} disabled={busy || Boolean(recovery)}><ArrowLeft size={17} />{backLabel}</button>
        <div className="editor-actions">
          {quick && memo && (
            <button type="button" className="icon-button privacy-eye"
              aria-label={memo.masked ? '关闭遮挡' : '开启遮挡'}
              title={memo.masked ? '悬停眼睛临时查看，点击关闭遮挡' : '开启遮挡'}
              aria-keyshortcuts={memo.masked ? 'Space' : undefined}
              disabled={busy}
              onPointerEnter={(event) => {
                if (event.pointerType === 'touch' || pointerOverEye.current) return;
                pointerOverEye.current = true;
                reveal();
              }}
              onPointerLeave={() => { pointerOverEye.current = false; revoke(); }}
              onBlur={revoke}
              onKeyDown={(event) => {
                if (!memo.masked || event.code !== 'Space') return;
                event.preventDefault();
                if (!event.repeat) reveal();
              }}
              onKeyUp={(event) => {
                if (!memo.masked || event.code !== 'Space') return;
                event.preventDefault();
                revoke();
              }}
              onClick={() => { revoke(); void act(memo.masked ? 'unmask' : 'mask'); }}>
              {memo.masked ? <EyeOff size={19} /> : <Eye size={19} />}
            </button>
          )}
          {memo && !recovery && (
            <details className="action-menu" onBlur={(event) => {
              if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) event.currentTarget.open = false;
            }} onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                event.preventDefault();
                event.currentTarget.open = false;
                event.currentTarget.querySelector('summary')?.focus();
              } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                event.currentTarget.open = true;
                const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')];
                const index = buttons.indexOf(event.target as HTMLButtonElement);
                const next = event.key === 'ArrowDown' ? index + 1 : (index < 0 ? 0 : index) - 1;
                buttons[(next + buttons.length) % buttons.length]?.focus();
              }
            }}>
              <summary className="icon-button" aria-label="更多备忘操作" title="更多备忘操作"><Ellipsis size={19} /></summary>
              <div className="action-options" aria-label="备忘操作">
                {actions.map((action) => {
                  const { label, icon: Icon } = actionInfo[action];
                  return <button type="button" className="button subtle" key={action} disabled={busy} onClick={(event) => {
                    const menu = event.currentTarget.closest('details');
                    menu?.removeAttribute('open');
                    menu?.querySelector('summary')?.focus({ preventScroll: true });
                    if (action === 'purge') setConfirm(true);
                    else void act(action);
                  }}><Icon size={16} />{label}</button>;
                })}
              </div>
            </details>
          )}
        </div>
      </header>

      {loadError && <p className="editor-alert error-text" role="alert">{loadError}</p>}
      {loadError && recovery && <div className="confirm-panel">
        <p>保留了这条备忘的未保存草稿。</p><button type="button" className="button subtle" onClick={discardRecovery}>放弃草稿</button>
      </div>}
      {actionError && <p className="editor-alert error-text" role="alert">{actionError}</p>}
      {!memo && !loadError && <p className="editor-alert" role="status">正在读取备忘…</p>}
      {confirm && (
        <div className="confirm-panel" role="group" aria-label="确认彻底删除">
          <p>彻底删除这条备忘及附件后，将无法恢复。</p>
          <button type="button" className="button subtle" disabled={busy} onClick={() => setConfirm(false)}>取消</button>
          <button type="button" className="button danger" disabled={busy} onClick={() => void act('purge')}>彻底删除</button>
        </div>
      )}
      {memo?.masked && <HiddenContent peek={peek} peekError={peekError} quick={quick} holdingDraft={Boolean(recovery)} />}
      {memo && !memo.masked && (
        <div className="editing-frame" hidden={conceal}>
          {recovery && (
            <div className="confirm-panel" role="group" aria-label="未保存的草稿">
              <p>这条备忘已有新版本。可以复制先前未保存的文字，或放弃这份草稿。</p>
              {recovery.images.length > 0 && <p>草稿含 {recovery.images.length} 张待保存图片。</p>}
              <CopyDraft text={[recovery.title, recovery.plain].filter(Boolean).join('\n')} />
              <button type="button" className="button subtle" onClick={discardRecovery}>放弃草稿</button>
            </div>
          )}
          <EditingSurface key={entry.key} memo={memo} busy={busy} recovering={Boolean(recovery)} onSaved={saved} onReload={() => void reload(true)}
            onDirty={() => clearFor(id)} surfaceRef={surface} interpretation={interpretation} onOrganize={() => void organize()} />
          {!recovery && <ReviewPanel controller={interpretation} onSource={onSource} />}
        </div>
      )}
    </section>
  );
}
