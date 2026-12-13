import { invoke } from '@tauri-apps/api/core';
import { Archive, ArrowLeft, ArrowUpRight, ArchiveRestore, FileText, Minus, Plus, SquarePen, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Composer, useComposer } from './Composer';
import { listenForQuickInput, type Capture } from './desktop';
import { MemoEditor, type MemoEditorHandle } from './MemoEditor';
import { MemoList, SearchField, useMemoCollection, type MemoChange } from './MemoList';
import type { Action, Memo, Scope } from './memos';
import { useExitGuard } from './useExitGuard';

const quickStatus: Record<Capture['kind'], string> = {
  selected: '已载入选区，可以编辑后保存。',
  empty: '没有选中文字，可以直接输入。',
  unsupported: '当前应用无法读取选区，请先复制再粘贴。',
  protected: '受保护的输入框，无法读取选区。',
  timeout: '获取选区超时，可以手动输入或粘贴。',
  manual: '输入文字，或按 Ctrl + V 粘贴。',
};

const actionFailures = {
  hide_window: '暂时无法收起，请再试一次。',
  open_quick: '快记暂时无法打开，可从托盘重试。',
  open_main: '主窗口暂时无法打开，可从托盘重试。',
};

type Page = { kind: 'list' | 'compose' } | { kind: 'memo'; id: string };

const scopeInfo = {
  active: { label: '备忘', icon: FileText, empty: '还没有备忘。' },
  archived: { label: '归档', icon: Archive, empty: '还没有归档备忘。' },
  trash: { label: '回收站', icon: Trash2, empty: '回收站是空的。' },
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

export function MainWindow({ desktop }: { desktop: boolean }) {
  const [scope, setScope] = useState<Scope>('active');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<Page>({ kind: 'list' });
  const [hotkeyAvailable, setHotkeyAvailable] = useState<boolean | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const editor = useRef<MemoEditorHandle>(null);
  const navigation = useRef(0);
  const { busy, error, run } = useWindowAction();
  const memoChanged = useCallback((change: MemoChange) => editor.current?.changed(change), []);
  const collection = useMemoCollection(scope, query, desktop, memoChanged);
  const composer = useComposer(collection.refresh);
  useExitGuard(editor, composer.draft.status);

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

  useLayoutEffect(() => {
    if (page.kind === 'compose') input.current?.focus({ preventScroll: true });
  }, [page]);

  function navigate(next: Page, nextScope = scope) {
    if (next.kind === 'memo' && page.kind === 'memo' && next.id === page.id) return;
    const attempt = ++navigation.current;
    void (async () => {
      if (editor.current && !(await editor.current.flush())) return;
      if (attempt !== navigation.current) return;
      setScope(nextScope);
      if (scope !== nextScope || next.kind === 'compose') setQuery('');
      setPage(next);
    })();
  }

  function afterAction(action: Action) {
    collection.refresh();
    if (action === 'archive' || action === 'unarchive' || action === 'trash' || action === 'purge' || action === 'restore') {
      setPage({ kind: 'list' });
    }
  }

  const selectedId = page.kind === 'memo' ? page.id : null;
  const panelOpen = page.kind !== 'list';

  return (
    <main className="main-window">
      <header className="main-header">
        <div className="brand"><Mark />DeskPlan</div>
        {desktop && (
          <div className="workspace-actions">
            {hotkeyAvailable === false && <span className="hotkey-warning" role="status">快捷键未启用，可能已被占用。</span>}
            <button type="button" className="button subtle quick-launch" disabled={busy} title="打开快记" onClick={() => run('open_quick')}>
              <SquarePen size={16} />打开快记 {hotkeyAvailable === true && <kbd>Alt + Q</kbd>}
            </button>
            <button type="button" className="icon-button tray-button" aria-label="收起到托盘" title="收起到托盘" disabled={busy} onClick={() => run('hide_window')}><Minus size={18} /></button>
          </div>
        )}
      </header>
      {error && <p className="workspace-error error-text" role="alert">{error}</p>}

      <div className="main-workspace" data-panel-open={panelOpen}>
        <aside className="sidebar" aria-label="备忘列表">
          <div className="sidebar-header">
            <div className="sidebar-heading"><h1>{scopeInfo[scope].label}</h1>
              {desktop && <button type="button" className="button primary" onClick={() => navigate({ kind: 'compose' }, 'active')}><Plus size={16} />新建备忘</button>}
            </div>
            {desktop && <>
              <SearchField query={query} onQuery={setQuery} />
              <nav className="scope-nav" aria-label="备忘分类">
                {(Object.keys(scopeInfo) as Scope[]).map((item) => {
                  const { label, icon: Icon } = scopeInfo[item];
                  return <button type="button" className="scope-button" key={item} aria-current={scope === item ? 'page' : undefined}
                    onClick={() => navigate({ kind: 'list' }, item)}><Icon size={15} />{label}</button>;
                })}
              </nav>
            </>}
          </div>
          <div className="sidebar-items">
            <MemoList memos={collection.memos} selectedId={selectedId} onSelect={(memo) => navigate({ kind: 'memo', id: memo.id })} empty={
              !desktop ? '在桌面应用中保存和搜索备忘。' : collection.error ? <>
                <p>暂时无法读取备忘。</p><button type="button" className="button subtle" onClick={collection.refresh}>重新读取</button>
              </> : !collection.ready ? '正在读取备忘…' : query.trim() ? '没有匹配的备忘。' : scopeInfo[scope].empty
            } />
          </div>
        </aside>

        <div className="main-detail">
          {selectedId ? (
            <MemoEditor key={selectedId} id={selectedId} editorRef={editor} onBack={() => navigate({ kind: 'list' })} onSaved={collection.refresh} onAction={afterAction} />
          ) : scope !== 'active' ? (
            <div className="detail-empty"><ArchiveRestore size={24} aria-hidden="true" /><p>选择一条备忘查看正文。</p></div>
          ) : (
            <section className="main-compose" aria-labelledby="compose-title">
              {panelOpen && <button type="button" className="button subtle back-button mobile-back" onClick={() => navigate({ kind: 'list' })}><ArrowLeft size={17} />返回列表</button>}
              <h2 id="compose-title">新建备忘</h2>
              <p>写下文字或粘贴图片，内容保存在这台电脑上。</p>
              <Composer controller={composer} inputRef={input} labelledBy="compose-title" disabled={!desktop} />
            </section>
          )}
        </div>
      </div>
    </main>
  );
}

export function QuickWindow() {
  const [session, setSession] = useState<{ kind: Capture['kind']; retained: boolean } | null>(null);
  const [listenerError, setListenerError] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const editor = useRef<MemoEditorHandle>(null);
  const navigation = useRef(0);
  const { busy, error, clearError, run } = useWindowAction();
  const memoChanged = useCallback((change: MemoChange) => editor.current?.changed(change), []);
  const collection = useMemoCollection('active', '', true, memoChanged);
  const { refresh } = collection;
  const composer = useComposer(refresh);
  const { loadPreview } = composer;
  useExitGuard(editor, composer.draft.status);

  const displayComposer = useCallback((capture: Capture | null) => {
    const attempt = ++navigation.current;
    const previous = editor.current;
    previous?.revoke();
    clearError();

    void (async () => {
      if (previous && !(await previous.flush())) return;
      if (attempt !== navigation.current) return;
      const replaced = loadPreview(capture?.kind === 'selected' ? capture.text : '');
      setSelectedId(null);
      setSession(capture ? { kind: capture.kind, retained: !replaced } : null);
      if (capture) refresh();
    })();
  }, [clearError, loadPreview, refresh]);

  useEffect(() => listenForQuickInput(
    displayComposer,
    () => displayComposer(null),
    () => setListenerError(true),
  ), [displayComposer]);

  useLayoutEffect(() => {
    if (session && !selectedId) input.current?.focus({ preventScroll: true });
  }, [session, selectedId]);

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat) return;
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      editor.current?.revoke();
      run('hide_window');
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [run]);

  const status = listenerError ? '快记暂时无法接收选区，可以手动输入。' : session?.retained
    ? '保留了上次待保存的草稿。' : session && quickStatus[session.kind];

  function openMemo(memo: Memo) {
    navigation.current += 1;
    setSelectedId(memo.id);
  }

  function returnToComposer() {
    const attempt = ++navigation.current;
    editor.current?.revoke();
    void (async () => {
      if (editor.current && !(await editor.current.flush())) return;
      if (attempt === navigation.current) setSelectedId(null);
    })();
  }

  function afterAction(action: Action) {
    collection.refresh();
    if (action === 'archive' || action === 'trash') setSelectedId(null);
  }

  function nativeAction(action: 'open_main' | 'hide_window') {
    editor.current?.revoke();
    run(action);
  }

  return (
    <main className="quick-window">
      <header className="quick-header">
        <h1><Mark />快记</h1>
        <div className="workspace-actions">
          <button type="button" className="button subtle" disabled={busy} onClick={() => nativeAction('open_main')}>打开主窗 <ArrowUpRight size={15} /></button>
          <button type="button" className="icon-button close-button" aria-label="收起快记" aria-keyshortcuts="Escape"
            title="收起快记（Esc）" disabled={busy} onClick={() => nativeAction('hide_window')}><X size={19} /></button>
        </div>
      </header>
      {error && <p className="quick-status error-text" role="alert">{error}</p>}
      {selectedId ? (
        <MemoEditor key={selectedId} id={selectedId} quick editorRef={editor} onBack={returnToComposer} onSaved={collection.refresh} onAction={afterAction} />
      ) : (
        <div className="quick-home">
          <section className="quick-compose" aria-labelledby="quick-title">
            <h2 id="quick-title" className="sr-only">快记内容</h2>
            <p className="quick-status" role="status">{status || quickStatus.manual}</p>
            <Composer controller={composer} inputRef={input} labelledBy="quick-title" />
          </section>
          <section className="quick-recent" aria-labelledby="recent-title">
            <h2 id="recent-title">备忘</h2>
            <MemoList memos={collection.memos} selectedId={null} compact onSelect={openMemo}
              empty={collection.error ? <><p>暂时无法读取备忘。</p><button type="button" className="button subtle" onClick={collection.refresh}>重新读取</button></>
                : collection.ready ? '还没有备忘。' : '正在读取备忘…'} />
          </section>
        </div>
      )}
    </main>
  );
}
