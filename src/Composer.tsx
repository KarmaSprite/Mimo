import { checkpoint, readRecovery } from './recovery';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ArrowUp, ClipboardCopy, ClipboardPaste, FileImage, Paperclip, X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { PreviewPanel, ReferenceDate, ReviewPanel, todayReference, useLocalPreview, validReference, type ReviewController } from './Interpretation';
import { VoiceHelp, VoiceInput } from './VoiceInput';
import { addImages, memoError, textDocument } from './memoUi';
import { saveMemo, type Memo } from './memos';

interface Draft {
  text: string;
  images: File[];
  selected: boolean;
  reference: string;
  onlySave: boolean;
  requestId: string | null;
  status: 'draft' | 'saving' | 'saved' | 'failed';
  error: string;
}

function blankDraft(text = '', selected = false): Draft {
  return { text, images: [], selected, reference: todayReference(), onlySave: false, requestId: null, status: 'draft', error: '' };
}

interface SavedDraft {
  reference: string;
  selected: boolean;
  actionId: string;
  organize: boolean;
}

export function useComposer(onSaved: (memo: Memo, context: SavedDraft) => void, onSaving: () => void, recover = false) {
  const [pending, setPending] = useState(() => recover ? readRecovery() : null);
  const [unprotected, setUnprotected] = useState(false);
  const [draft, setDraft] = useState(blankDraft);
  const current = useRef(draft);

  const replace = useCallback((next: Draft) => {
    current.current = next;
    setDraft(next);
    if (recover) setUnprotected(!checkpoint(next));
  }, [recover]);

  function resolveRecovery(restore: boolean) {
    if (!pending) return;
    setPending(null);
    replace(restore ? { ...blankDraft(pending.text), reference: pending.reference, requestId: pending.requestId } : blankDraft());
  }

  // A preview can be dismissed or replaced by Alt+Q. A pending or failed write is retained.
  const loadPreview = useCallback((text = '', selected = false) => {
    const { status } = current.current;
    if (status === 'saving' || status === 'failed') return false;
    replace(blankDraft(text, selected));
    return true;
  }, [replace]);

  // Explicit cancellation can discard a failed selection. Incoming hotkeys
  // must still go through loadPreview so they never discard an unsaved retry.
  const discard = useCallback(() => {
    if (current.current.status === 'saving') return false;
    replace(blankDraft());
    return true;
  }, [replace]);

  function update(change: Partial<Pick<Draft, 'text' | 'images' | 'selected'>>, expected?: Draft) {
    const previous = current.current;
    if (previous.status === 'saving' || (expected && expected !== previous)) return false;
    const startsToday = recover && !previous.text.trim() && !previous.images.length && (change.text?.trim() || change.images?.length);
    replace({ ...previous, ...change, reference: startsToday ? todayReference() : previous.reference,
      requestId: null, status: previous.status === 'failed' ? 'failed' : 'draft' });
    return true;
  }

  function setReference(reference: string) {
    const previous = current.current;
    if (previous.status !== 'saving' && reference !== previous.reference) replace({ ...previous, reference, requestId: null });
  }

  async function send(saveOnly?: boolean) {
    const previous = current.current;
    if (previous.status === 'saving' || (!previous.text.trim() && previous.images.length === 0)) return;
    const onlySave = (saveOnly ?? previous.onlySave) || !previous.text.trim();
    const reference = validReference(previous.reference) ? previous.reference : undefined;
    if (!onlySave && !reference) return;
    const requestId = previous.requestId ?? crypto.randomUUID();
    replace({ ...previous, requestId, onlySave, status: 'saving', error: '' });
    onSaving();
    let memo: Memo;
    try {
      memo = await saveMemo({
        requestId, id: null, expectedRevision: null, title: '', plain: previous.text,
        body: textDocument(previous.text), images: previous.images, selected: previous.selected, reference,
      });
    } catch (error) {
      replace({ ...previous, requestId, onlySave, status: 'failed', error: memoError(error) });
      return;
    }
    replace({ ...blankDraft(), status: 'saved' });
    onSaved(memo, { reference: previous.reference, selected: previous.selected, actionId: requestId, organize: !onlySave });
  }

  return { draft, update, loadPreview, discard, setReference, send, pending, resolveRecovery, unprotected };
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
      <button type="button" className="icon-button image-picker" aria-label="添加图片" title="添加图片附件" disabled={disabled} onClick={() => void choose()}>
        <Paperclip size={17} /><span>图片附件</span>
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

export function Composer({ controller, inputRef, labelledBy, disabled = false, previewActive, refreshStamp, interpretation, onSource, showPaste = false, placeholder = '写下一件事…' }: {
  controller: ReturnType<typeof useComposer>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  labelledBy: string;
  disabled?: boolean;
  previewActive: boolean;
  refreshStamp: number;
  interpretation: ReviewController;
  onSource: (id: string) => void;
  showPaste?: boolean;
  placeholder?: string;
}) {
  const { draft, update, send, setReference } = controller;
  const [fileError, setFileError] = useState('');
  const [pasteFeedback, setPasteFeedback] = useState<{ draft: Draft; stamp: number; text: string } | null>(null);
  const pasteRequest = useRef<symbol | null>(null);
  const composing = useRef(false);
  const [composition, setComposition] = useState(false);
  const helpId = useId();
  const voiceId = useId();
  const [voiceHelp, setVoiceHelp] = useState(false);
  function toggleVoiceHelp() {
    setVoiceHelp(!voiceHelp);
    inputRef.current?.focus();
  }
  useLayoutEffect(() => {
    if (!previewActive || draft.status === 'saved') setVoiceHelp(false);
  }, [previewActive, draft.status]);
  const busy = disabled || draft.status === 'saving';
  const local = useLocalPreview({ text: draft.text, reference: draft.reference, selected: draft.selected, revision: refreshStamp },
    previewActive && !busy && !composition);
  const empty = !draft.text.trim() && draft.images.length === 0;
  const showOnlySave = Boolean(draft.text.trim());
  const pasteError = showPaste && pasteFeedback?.draft === draft && pasteFeedback.stamp === refreshStamp ? pasteFeedback.text : '';

  useLayoutEffect(() => () => {
    pasteRequest.current = null;
  }, [busy, composition, draft, previewActive, refreshStamp, showPaste]);

  async function pasteText() {
    const field = inputRef.current;
    if (!field || busy || composing.current) return;
    const { selectionStart, selectionEnd } = field;
    const request = Symbol();
    pasteRequest.current = request;
    setPasteFeedback(null);

    let text: string;
    try {
      text = (await navigator.clipboard.readText()).replace(/\r\n?/g, '\n');
    } catch {
      if (pasteRequest.current === request) setPasteFeedback({ draft, stamp: refreshStamp, text: '暂时无法读取剪贴板，请在输入框按 Ctrl + V 粘贴。' });
      return;
    }
    if (pasteRequest.current !== request || composing.current) return;
    if (!text) {
      setPasteFeedback({ draft, stamp: refreshStamp, text: '剪贴板没有文字，可在输入框按 Ctrl + V 粘贴。' });
      return;
    }
    if (field.selectionStart !== selectionStart || field.selectionEnd !== selectionEnd) return;
    const next = draft.text.slice(0, selectionStart) + text + draft.text.slice(selectionEnd);
    if (!update({ text: next, selected: true }, draft)) return;
    field.setRangeText(text, selectionStart, selectionEnd, 'end');
    field.focus({ preventScroll: true });
    interpretation.clearPending();
  }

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
          placeholder={placeholder}
          onChange={(event) => { interpretation.clearPending(); update({ text: event.currentTarget.value }); }}
          onCompositionStart={() => { composing.current = true; setComposition(true); }}
          onCompositionEnd={() => { composing.current = false; setComposition(false); }}
          onKeyDown={(event) => {
            if (voiceHelp || event.key !== 'Enter' || event.shiftKey || event.repeat || event.defaultPrevented) return;
            if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            if (!disabled) void send();
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files);
            if (files.length === 0) {
              if (event.clipboardData.getData('text/plain')) update({ selected: true });
              return;
            }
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
          {showPaste && <button type="button" className="icon-button" aria-label="粘贴文字" title="粘贴文字"
            disabled={busy || composition} onClick={() => void pasteText()}><ClipboardPaste size={17} /></button>}
          <p id={helpId}>{voiceHelp ? '核对后点击保存' : <><kbd>Enter</kbd> 保存 <span aria-hidden="true">·</span> <kbd>Shift + Enter</kbd> 换行</>}</p>
          {showOnlySave && <button type="button" className="button subtle" disabled={busy || composition} onClick={() => void send(true)}>仅保存</button>}
          <VoiceInput active={voiceHelp} onToggle={toggleVoiceHelp} disabled={busy || composition} helpId={voiceId} />
          <button type="button" className="button primary save-button"
            disabled={busy || empty || composition || (showOnlySave && !draft.onlySave && !validReference(draft.reference))} onClick={() => void send()}>
            <ArrowUp size={16} />{draft.status === 'failed' ? '重试' : '保存'}
          </button>
        </div>
      </div>
      {voiceHelp && <VoiceHelp id={voiceId} onClose={toggleVoiceHelp} />}
      <div className="composer-feedback" aria-live="polite">
        {(fileError || pasteError || draft.error) && <span className="error-text">{fileError || pasteError || draft.error}</span>}
        {draft.status === 'saving' && '正在保存…'}
        {draft.status === 'saved' && '已保存到本机'}
        {draft.status === 'failed' && <CopyDraft text={draft.text} />}
      </div>
      {showOnlySave && <div className="composer-reference">
        <ReferenceDate value={draft.reference} onChange={(value) => {
          interpretation.clearPending();
          setReference(value);
        }} disabled={busy} />
        {!validReference(draft.reference) && <span className="error-text">请选择有效的参考日。</span>}
      </div>}
      <PreviewPanel review={local} onSource={onSource} />
      <ReviewPanel controller={interpretation} onSource={onSource} previousMemo />
    </div>
  );
}
