import { Archive, ArchiveRestore, ChevronUp, CornerDownLeft, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { FilePicker, PendingImages, type useComposer } from './Composer';
import { addImages, memoTitle } from './memoUi';
import { changeMemo, type Memo } from './memos';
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
  function attach(files: File[]) {
    const next = addImages(draft.images, files);
    setProblem(next.error);
    if (!next.error) update({ images: next.images });
  }
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = Math.min(field.scrollHeight, 108) + 'px';
  }, [draft.text, input]);
  return <div className="entry-area">
    {dictating && <VoiceHelp id="desk-voice" onClose={() => setDictating(false)} />}
    {(problem || draft.error || status) && <p role="status">{problem || draft.error || status}</p>}
    <PendingImages images={draft.images} disabled={saving} onRemove={(index) => {
      setProblem('');
      update({ images: draft.images.filter((_, i) => i !== index) });
    }} />
    <form className="entry" onSubmit={(e) => { e.preventDefault(); void send(true); }}>
      <FilePicker onFiles={attach} disabled={saving} onError={setProblem} />
      <textarea rows={1} ref={input} placeholder="随手记…" aria-label="随手记" autoComplete="off" spellCheck={false}
        readOnly={saving} value={draft.text} onChange={(e) => update({ text: e.currentTarget.value })}
        onPaste={(e) => {
          const files = Array.from(e.clipboardData.files);
          if (files.length) { e.preventDefault(); if (!saving) attach(files); }
        }}
        onKeyDown={(e) => {
          if (dictating || e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          e.preventDefault();
          if (!e.repeat) void send(true);
        }} />
      <VoiceInput active={dictating} disabled={saving} helpId="desk-voice"
        onToggle={() => { setDictating(!dictating); input.current?.focus(); }} />
      <button type="submit" className="icon-button" disabled={saving || (!draft.text.trim() && !draft.images.length)}
        aria-label="保存" title="保存"><CornerDownLeft size={19} /></button>
    </form>
  </div>;
}

export function ArchiveShelf({ onChange, onRead }: { onChange: () => void; onRead: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const collection = useMemoCollection('archived', '', open, useCallback(() => {}, []));
  useEffect(() => {
    if (!open) return;
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  async function change(item: Memo, action: 'unarchive' | 'trash') {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await changeMemo(item, action);
      onChange();
    } catch { setError('未能更新归档，请刷新后重试。'); }
    finally { collection.refresh(); setBusy(false); }
  }
  return <div className="shelf" ref={root}>
    <button className="shelf-trigger" type="button" aria-label="归档" aria-expanded={open} ref={trigger}
      onClick={() => { setOpen(!open); setError(''); }}>
      <Archive size={15} />归档<ChevronUp size={14} />
    </button>
    {open && <section className="shelf-panel" aria-label="已归档">
      <header><h3>归档</h3><button className="icon-button" type="button" aria-label="关闭归档" onClick={() => setOpen(false)}><X size={17}/></button></header>
      {error && <p role="alert">{error}</p>}
      {!collection.memos.length && <p>{collection.error ? '无法读取归档' : collection.ready ? '暂无归档' : '读取中…'}</p>}
      {collection.memos.map((m) => <div key={m.id} className="shelf-row">
        <button className="shelf-name" type="button" onClick={() => onRead(m.id)}>{memoTitle(m)}</button>
        <button className="icon-button" type="button" title="恢复到备忘" aria-label="恢复到备忘" disabled={busy} onClick={() => void change(m, 'unarchive')}><ArchiveRestore size={17} /></button>
        <button className="icon-button" type="button" title="移到回收站" aria-label="移到回收站" disabled={busy} onClick={() => void change(m, 'trash')}><Trash2 size={16} /></button>
      </div>)}
    </section>}
  </div>;
}
