import { invoke } from '@tauri-apps/api/core';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { listenForQuickInput, type Capture } from './desktop';

const sample = '周五 17:00 前交实验报告。';

const quickStatus: Record<Capture['kind'], string> = {
  selected: '已载入选区，可以编辑。',
  empty: '没有选中文字。',
  unsupported: '当前应用无法读取选区，请先复制再粘贴。',
  protected: '受保护的输入框，无法读取选区。',
  timeout: '获取选区超时，可以手动输入或粘贴。',
  manual: '可在这里直接输入，或粘贴已复制的内容。',
};

const actionFailures = {
  hide_window: '暂时无法收起，请再试一次。',
  open_quick: '快记暂时无法打开，可从托盘重试。',
  open_main: '主窗口暂时无法打开，可从托盘重试。',
};

function useWindowAction() {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const clearError = useCallback(() => setError(''), []);

  const run = useCallback((command: keyof typeof actionFailures) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    void invoke(command).catch(() => setError(actionFailures[command])).finally(() => {
      inFlight.current = false;
      setBusy(false);
    });
  }, []);

  return { busy, error, clearError, run };
}

function Mark() {
  return <span className="note-mark" aria-hidden="true" />;
}

function PaperInput({ label, describedBy, value, onChange, placeholder, inputRef }: {
  label: string;
  describedBy: string;
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
  inputRef: Ref<HTMLTextAreaElement>;
}) {
  return (
    <textarea
      ref={inputRef}
      className="paper-input"
      aria-labelledby={label}
      aria-describedby={describedBy}
      autoComplete="off"
      spellCheck={false}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      placeholder={placeholder}
    />
  );
}

export function MainWindow({ desktop }: { desktop: boolean }) {
  const [draft, setDraft] = useState('');
  const [hotkeyAvailable, setHotkeyAvailable] = useState<boolean | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const { busy, error, run } = useWindowAction();

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void invoke<boolean>('hotkey_available').then((available) => {
      if (active) setHotkeyAvailable(available);
    }).catch(() => {
      if (active) setHotkeyAvailable(false);
    });
    return () => { active = false; };
  }, [desktop]);

  const hasSample = draft === sample;

  return (
    <main className="main-window">
      <header className="main-header">
        <div className="brand"><Mark />DeskPlan</div>
        {desktop && (
          <button className="button subtle tray-button" disabled={busy} onClick={() => run('hide_window')}>
            收起到托盘
          </button>
        )}
      </header>

      <div className="main-body">
        <section className="main-note" aria-labelledby="note-title">
          <h1 id="note-title">随手记</h1>
          <p className="note-description" id="note-description">文字仅保留在内存中，退出后清空。</p>
          <PaperInput
            inputRef={input}
            label="note-title"
            describedBy="note-description"
            value={draft}
            onChange={setDraft}
            placeholder="写下一件事…"
          />
          <div className="sample-control">
            <button
              className="button subtle"
              disabled={!hasSample && draft.trim() !== ''}
              onClick={() => {
                setDraft(hasSample ? '' : sample);
                input.current?.focus();
              }}
            >
              {hasSample ? '清空样例' : '填入样例'}
            </button>
          </div>
        </section>

        <aside className="quick-guide" aria-labelledby="guide-title">
          <h2 id="guide-title">快记</h2>
          <div className="shortcut" aria-label="Alt 加 Q">
            <kbd>Alt</kbd><span aria-hidden="true">+</span><kbd>Q</kbd>
          </div>
          <p className="guide-copy" role="status">
            {!desktop && '在桌面应用中可用。'}
            {desktop && hotkeyAvailable === null && '正在检查快捷键…'}
            {desktop && hotkeyAvailable === true && '选中文字后按快捷键，打开选区预览。'}
            {desktop && hotkeyAvailable === false && '快捷键未启用，可能已被占用。可从托盘打开。'}
          </p>
          {desktop && (
            <button className="button primary" disabled={busy} onClick={() => run('open_quick')}>
              打开快记 <span aria-hidden="true">↗</span>
            </button>
          )}
        </aside>
        {error && <p className="main-error" role="alert">{error}</p>}
      </div>
    </main>
  );
}

export function QuickWindow() {
  const [session, setSession] = useState<{ kind: Capture['kind'] } | null>(null);
  const [text, setText] = useState('');
  const [listenerError, setListenerError] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const { busy, error, clearError, run } = useWindowAction();

  useEffect(() => listenForQuickInput(
    (capture) => {
      setText(capture.kind === 'selected' ? capture.text : '');
      setSession({ kind: capture.kind });
      clearError();
    },
    () => {
      setText('');
      setSession(null);
      clearError();
    },
    () => setListenerError(true),
  ), [clearError]);

  useLayoutEffect(() => {
    if (session) input.current?.focus({ preventScroll: true });
  }, [session]);

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat) return;
      // Esc first belongs to the IME while a candidate is being composed.
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      run('hide_window');
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [run]);

  const status = listenerError
    ? '快记暂时无法接收选区，可以手动输入。'
    : session && quickStatus[session.kind];

  return (
    <main className="quick-window">
      <header className="quick-header">
        <h1 id="quick-title"><Mark />快记</h1>
        <button
          className="button subtle close-button"
          aria-label="收起快记"
          aria-keyshortcuts="Escape"
          title="收起快记（Esc）"
          disabled={busy}
          onClick={() => run('hide_window')}
        >
          <span aria-hidden="true">×</span>
        </button>
      </header>

      <p className="quick-status" id="quick-status" role="status">
        {error || status || quickStatus.manual}
      </p>
      <PaperInput
        inputRef={input}
        label="quick-title"
        describedBy="quick-status"
        value={text}
        onChange={setText}
        placeholder="输入文字或按 Ctrl + V 粘贴"
      />
      <footer className="quick-footer">
        <p className="discard-note"><kbd>Esc</kbd> 收起后清空</p>
        <button className="button subtle" disabled={busy} onClick={() => run('open_main')}>
          打开主窗 <span aria-hidden="true">↗</span>
        </button>
      </footer>
    </main>
  );
}
