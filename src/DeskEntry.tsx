import { useSurface } from './useSurface';
import { Archive, ArchiveRestore, ChevronUp, CornerDownLeft, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { FilePicker, PendingImages, type useComposer } from './Composer';
import { addImages, memoTitle } from './memoUi';
import { changeMemo, type Memo } from './memos';
import { restoreArchived } from './agenda';
import { useMemoCollection } from './MemoList';
import { VoiceHelp, VoiceInput } from './VoiceInput';

export function DeskEntry({ controller, input, status }: {
  controller: ReturnType<typeof useComposer>;
  input: RefObject<HTMLTextAreaElement | null>;
  status: string;
}) {
  const { draft, send, update } = controller;
  const [problem, setProblem] = useState('');
  const [dictating, setDictating] = useState(false);
  const saving = draft.status === 'saving';
  const ready = Boolean(draft.text.trim() || draft.images.length);
  const failed = draft.status === 'failed';
  const composing = useRef(false);
  const [dragFiles, setDragFiles] = useState(false);
  function attach(files: File[]) {
    if (saving || !files.length) return;
    const next = addImages(draft.images, files);
    setProblem(next.error);
    if (!next.error) {
      update({ images: next.images });
      input.current?.focus({ preventScroll: true });
    }
  }
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    const fit = () => {
      field.style.height = 'auto';
      field.style.height = Math.min(field.scrollHeight, 108) + 'px';
    };
    fit();
    let width = field.clientWidth;
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (field.clientWidth === width) return;
      width = field.clientWidth;
      fit();
    });
    observer?.observe(field);
    return () => observer?.disconnect();
  }, [draft.text, input]);
  const returnFocus = useRef(false);
  useLayoutEffect(() => {
    if (saving || !returnFocus.current) return;
    returnFocus.current = false;
    const focus = document.activeElement;
    if (focus === document.body || focus?.closest('.entry')) input.current?.focus({ preventScroll: true });
  }, [saving, input, draft.status]);
  function submit() {
    if (!composing.current && !saving && ready) {
      setProblem('');
      returnFocus.current = true;
      void send(true);
    }
  }
  if (controller.pending) {
    const resolve = (restore: boolean) => {
      controller.resolveRecovery(restore);
      requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
    };
    return <div className="draft-recovery" role="group" aria-label="上次的草稿">
      <span>{controller.pending.attachments ? '有未保存的文字，图片需要重新添加' : '有一条未保存的草稿'}</span>
      <button type="button" className="button subtle" onClick={() => resolve(false)}>丢弃</button>
      <button type="button" className="button primary" onClick={() => resolve(true)}>恢复</button>
    </div>;
  }
  return <div className="entry-area" data-ready={ready} data-saving={saving}>
    {controller.unprotected && <p className="entry-status" role="status">无法暂存草稿，请及时保存。</p>}
    {dictating && <VoiceHelp id="desk-voice" onClose={() => setDictating(false)} />}
    {(problem || draft.error || status || saving) && <p className="entry-status" role="status">
      {saving ? '正在保存…' : problem || draft.error || status}
    </p>}
    <PendingImages images={draft.images} disabled={saving} onRemove={(index) => {
      setProblem('');
      update({ images: draft.images.filter((_, i) => i !== index) });
      input.current?.focus({ preventScroll: true });
    }} />
    <form className="entry" data-files={dragFiles || undefined}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = saving ? 'none' : 'copy';
        setDragFiles(!saving);
      }}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragFiles(false);
      }}
      onDrop={event => {
        setDragFiles(false);
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        attach(Array.from(event.dataTransfer.files));
      }}
      data-filled={ready || undefined} aria-busy={saving} onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <FilePicker onFiles={attach} disabled={saving} onError={setProblem} />
      <textarea rows={1} ref={input} placeholder={dragFiles ? '松开添加图片' : '想到什么，记下来…'} aria-label="随手记" autoComplete="off" spellCheck={false}
        readOnly={saving} value={draft.text} onChange={(e) => { setProblem(''); update({ text: e.currentTarget.value }); }}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onBlur={() => { composing.current = false; }}
        onPaste={(e) => {
          const files = Array.from(e.clipboardData.files);
          if (files.length) { e.preventDefault(); if (!saving) attach(files); }
        }}
        onKeyDown={(e) => {
          if (dictating || composing.current || e.key !== 'Enter' || e.shiftKey
            || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          e.preventDefault();
          if (!e.repeat) submit();
        }} />
      <VoiceInput active={dictating} disabled={saving} helpId="desk-voice"
        onToggle={() => { setDictating(!dictating); input.current?.focus(); }} />
      <button type="submit" className="icon-button" disabled={saving || !ready}
        aria-label={failed ? '重试保存' : '保存'} title={failed ? '重试保存' : '保存（Enter）'}>
        <CornerDownLeft size={18} />
      </button>
    </form>
  </div>;
}

export function ArchiveShelf({ onChange, onRead }: { onChange: () => void; onRead: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const { shown, surface, dismissNow } = useSurface(open ? true : null);
  const collection = useMemoCollection('archived', '', !!shown, useCallback(() => {}, []));
  useEffect(() => {
    if (!open) return;
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }
    function close() { dismissNow(); setOpen(false); }
    const panel = root.current?.querySelector<HTMLElement>('.shelf-panel');
    function fit() {
      if (panel && trigger.current) panel.style.maxHeight = Math.max(90, trigger.current.getBoundingClientRect().top - 16) + 'px';
    }
    fit();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    if (root.current?.parentElement?.parentElement) observer?.observe(root.current.parentElement.parentElement);
    window.addEventListener('resize', fit);
    window.addEventListener('blur', close);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', fit);
      window.removeEventListener('blur', close);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open, dismissNow]);

  // Enter the first archived row once. Leave focus alone during subsequent refreshes.
  const entering = useRef(false);
  useLayoutEffect(() => {
    if (!open) { entering.current = false; return; }
    if (!collection.ready || entering.current) return;
    entering.current = true;
    if (document.activeElement === trigger.current) {
      root.current?.querySelector<HTMLElement>('.shelf-name, .shelf-panel:has(> p) header button')?.focus({ preventScroll: true });
    }
  }, [open, collection.ready]);

  async function change(item: Memo, action: 'unarchive' | 'trash') {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'unarchive') {
        const { day, warning } = await restoreArchived(item);
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
        window.dispatchEvent(new CustomEvent('mimo:restored', { detail: { id: item.id, day, warning } }));
      } else await changeMemo(item, action);
      onChange();
    } catch { setError('未能更新归档，请刷新后重试。'); }
    finally { collection.refresh(); setBusy(false); }
  }
  return <div className="shelf" ref={root} onBlur={(e) => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false);
  }}>
    <button className="shelf-trigger" aria-controls={open ? 'archived-notes' : undefined} type="button" aria-label="归档" aria-expanded={open} ref={trigger}
      onClick={() => { setOpen(!open); setError(''); }}>
      <Archive size={15} />归档<ChevronUp size={14} />
    </button>
    {shown && <section {...surface} className="shelf-panel" id="archived-notes" aria-label="已归档">
      <header><h3>归档</h3><button className="icon-button" type="button" aria-label="关闭归档" onClick={() => { setOpen(false); trigger.current?.focus(); }}><X size={17}/></button></header>
      {error && <p role="alert">{error}</p>}
      {!collection.memos.length && <p>{collection.error ? '无法读取归档' : collection.ready ? '暂无归档' : '读取中…'}</p>}
      {collection.memos.map((m) => <div key={m.id} className="shelf-row">
        <button className="shelf-name" type="button" onClick={() => onRead(m.id)}>{memoTitle(m)}</button>
        <button className="icon-button" type="button" title="恢复" aria-label="恢复" disabled={busy} onClick={() => void change(m, 'unarchive')}><ArchiveRestore size={17} /></button>
        <button className="icon-button" type="button" title="移到回收站" aria-label="移到回收站" disabled={busy} onClick={() => void change(m, 'trash')}><Trash2 size={16} /></button>
      </div>)}
    </section>}
  </div>;
}
