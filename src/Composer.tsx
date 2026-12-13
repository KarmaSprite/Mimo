import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ArrowUp, ClipboardCopy, FileImage, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type Ref } from 'react';
import { addImages, memoError, textDocument } from './memoUi';
import { saveMemo, type Memo } from './memos';

interface Draft {
  text: string;
  images: File[];
  requestId: string | null;
  status: 'draft' | 'saving' | 'saved' | 'failed';
  error: string;
}

function blankDraft(text = ''): Draft {
  return { text, images: [], requestId: null, status: 'draft', error: '' };
}

export function useComposer(onSaved: (memo: Memo) => void) {
  const [draft, setDraft] = useState(blankDraft);
  const current = useRef(draft);

  const replace = useCallback((next: Draft) => {
    current.current = next;
    setDraft(next);
  }, []);

  // A preview can be dismissed or replaced by Alt+Q. A pending or failed write is retained.
  const loadPreview = useCallback((text = '') => {
    const { status } = current.current;
    if (status === 'saving' || status === 'failed') return false;
    replace(blankDraft(text));
    return true;
  }, [replace]);

  function update(change: Partial<Pick<Draft, 'text' | 'images'>>) {
    if (current.current.status === 'saving') return;
    const previous = current.current;
    replace({ ...previous, ...change, requestId: null, status: previous.status === 'failed' ? 'failed' : 'draft' });
  }

  async function send() {
    const previous = current.current;
    if (previous.status === 'saving' || (!previous.text.trim() && previous.images.length === 0)) return;
    const requestId = previous.requestId ?? crypto.randomUUID();
    replace({ ...previous, requestId, status: 'saving', error: '' });
    let memo: Memo;
    try {
      memo = await saveMemo({
        requestId, id: null, expectedRevision: null, title: '', plain: previous.text,
        body: textDocument(previous.text), images: previous.images,
      });
    } catch (error) {
      replace({ ...previous, requestId, status: 'failed', error: memoError(error) });
      return;
    }
    replace({ ...blankDraft(), status: 'saved' });
    onSaved(memo);
  }

  return { draft, update, loadPreview, send };
}

export function FilePicker({ onFiles, onError, disabled = false }: {
  onFiles: (files: File[]) => void;
  onError: (message: string) => void;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const nativePicker = useRef<{ ready: Promise<unknown>; closing: boolean } | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const finish = useCallback(() => {
    clearTimeout(timeout.current);
    const picker = nativePicker.current;
    if (!picker || picker.closing) return;
    picker.closing = true;
    // Close after the open request settles so a late acknowledgement cannot leave the guard active.
    void picker.ready.catch(() => undefined).then(() => invoke('picking_image', { active: false }))
      .catch(() => undefined).finally(() => { nativePicker.current = null; });
  }, []);

  useEffect(() => {
    const field = input.current;
    field?.addEventListener('cancel', finish);
    return () => {
      field?.removeEventListener('cancel', finish);
      finish();
    };
  }, [finish]);

  async function choose() {
    if (nativePicker.current) return;
    if (isTauri() && getCurrentWindow().label === 'quick') {
      const picker = { ready: invoke('picking_image', { active: true }), closing: false };
      nativePicker.current = picker;
      try {
        await picker.ready;
        if (picker.closing) return;
        timeout.current = setTimeout(finish, 300_000);
      } catch {
        finish();
        onError('图片选择器暂时无法打开，可以粘贴图片。');
        return;
      }
    }
    input.current?.click();
  }

  return (
    <>
      <input
        ref={input}
        hidden
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif"
        multiple
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          finish();
          if (files.length) onFiles(files);
        }}
      />
      <button type="button" className="icon-button" aria-label="添加图片" title="添加图片" disabled={disabled} onClick={() => void choose()}>
        <Plus size={17} />
      </button>
    </>
  );
}

export function PendingImages({ images, disabled, onRemove }: { images: File[]; disabled: boolean; onRemove: (index: number) => void }) {
  if (!images.length) return null;
  return (
    <div className="pending-images" aria-label="待保存图片">
      {images.map((image, index) => (
        <span className="file-chip" key={`${image.name}-${image.lastModified}-${index}`}>
          <FileImage size={14} aria-hidden="true" /> 图片 {index + 1}
          <button type="button" aria-label={`移除图片 ${index + 1}`} disabled={disabled} onClick={() => onRemove(index)}>
            <X size={13} />
          </button>
        </span>
      ))}
    </div>
  );
}

export function CopyDraft({ text }: { text: string }) {
  const [result, setResult] = useState<'idle' | 'copied' | 'select'>('idle');
  const copyField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (result === 'select') copyField.current?.focus(); }, [result]);
  if (!text) return null;
  return (
    <>
      <button type="button" className="button subtle" onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setResult('copied');
        } catch {
          setResult('select');
        }
      }}><ClipboardCopy size={14} />{result === 'copied' ? '已复制' : '复制草稿'}</button>
      {result === 'select' && (
        <textarea ref={copyField} className="paper-input recovered-text" aria-label="草稿文字，可按 Ctrl + C 复制" value={text} readOnly onFocus={(event) => event.currentTarget.select()} />
      )}
    </>
  );
}

export function Composer({ controller, inputRef, labelledBy, disabled = false }: {
  controller: ReturnType<typeof useComposer>;
  inputRef?: Ref<HTMLTextAreaElement>;
  labelledBy: string;
  disabled?: boolean;
}) {
  const { draft, update, send } = controller;
  const [fileError, setFileError] = useState('');
  const composing = useRef(false);
  const helpId = useId();
  const busy = disabled || draft.status === 'saving';

  function acceptFiles(files: File[]) {
    const next = addImages(draft.images, files);
    setFileError(next.error);
    if (!next.error) update({ images: next.images });
  }

  return (
    <div className="composer">
      <div className="composer-surface">
        <textarea
          className="paper-input composer-input"
          ref={inputRef}
          aria-labelledby={labelledBy}
          aria-describedby={helpId}
          value={draft.text}
          disabled={disabled}
          readOnly={draft.status === 'saving'}
          autoComplete="off"
          spellCheck={false}
          placeholder="写下一件事…"
          onChange={(event) => update({ text: event.currentTarget.value })}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => { composing.current = false; }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.repeat || event.defaultPrevented) return;
            if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            if (!disabled) void send();
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files);
            if (files.length === 0) return;
            event.preventDefault();
            if (!busy) acceptFiles(files);
          }}
        />
        <PendingImages images={draft.images} disabled={busy} onRemove={(index) => {
          setFileError('');
          update({ images: draft.images.filter((_, candidate) => candidate !== index) });
        }} />
        <div className="composer-controls">
          <FilePicker onFiles={acceptFiles} onError={setFileError} disabled={busy} />
          <p id={helpId}><kbd>Enter</kbd> 保存 <span aria-hidden="true">·</span> <kbd>Shift + Enter</kbd> 换行</p>
          <button type="button" className="button primary save-button" disabled={busy || (!draft.text.trim() && draft.images.length === 0)} onClick={() => void send()}>
            <ArrowUp size={16} />{draft.status === 'failed' ? '重试' : '保存'}
          </button>
        </div>
      </div>
      <div className="composer-feedback" aria-live="polite">
        {(fileError || draft.error) && <span className="error-text">{fileError || draft.error}</span>}
        {draft.status === 'saving' && '正在保存…'}
        {draft.status === 'saved' && '已保存到本机'}
        {draft.status === 'failed' && <CopyDraft text={draft.text} />}
      </div>
    </div>
  );
}
