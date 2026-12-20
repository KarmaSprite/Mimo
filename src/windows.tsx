import { Navigation } from './Today';
import { PinNotice, usePinNotice } from './PinNotice';
import { ClockPanel } from './ClockControl';
import { useClock } from './clock';
import { localCompletion } from './useCompletion';
import { DeskEntry, ArchiveShelf } from './DeskEntry';
import { useTimePrompt } from './TimePrompt';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Archive, ArrowLeft, ArchiveRestore, FileText, Search, PanelBottomClose, Plus, Settings, SquarePen, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityPane } from './ActivityPane';
import { WindowOptions } from './WindowOptions';
import { FloatingWindow, useFloatMode } from './FloatingWindow';
import { useResident } from './resident';
import { Composer, useComposer } from './Composer';
import { listenForQuickInput, type Capture } from './desktop';
import { useReview } from './Interpretation';
import { MemoEditor, type MemoEditorHandle } from './MemoEditor';
import { MemoList, SearchField, useMemoCollection, type MemoChange } from './MemoList';
import type { Action, Memo, Scope } from './memos';
import { ScheduleView } from './ScheduleView';
import { UnderstandingSettings } from './UnderstandingSettings';
import { Welcome } from './Welcome';
import { readProfile } from './welcomeProfile';
import { useExitGuard } from './useExitGuard';
import { ExitDialog } from './ExitDialog';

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
  float_mode: '悬浮窗暂时无法展开，请检查是否已暂停。',
  open_quick: '快记暂时无法打开，可从托盘重试。',
  open_main: '主窗口暂时无法打开，可从托盘重试。',
};

type Page =
  | { kind: 'list' | 'compose' }
  | { kind: 'stats'; pin?: string }
  | { kind: 'schedule'; suggestionEntry?: number; week?: boolean }
  | { kind: 'memo'; id: string; fromSchedule?: boolean };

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

  const run = useCallback((command: keyof typeof actionFailures, memoId?: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    const request = command === 'float_mode' ? invoke(command, { mode: 'next' })
      : memoId ? invoke(command, { memoId }) : invoke(command);
    void request.catch(() => setError(actionFailures[command])).finally(() => {
      inFlight.current = false;
      setBusy(false);
    });
  }, []);

  return { busy, error, clearError, run };
}

function Mark() {
  return <span className="brand-mark" aria-hidden="true" />;
}

function useWindowInterpretation(label: 'main' | 'quick') {
  const interpretation = useReview();
  const { clear, invalidate } = interpretation;
  const [refreshStamp, setRefreshStamp] = useState(0);

  const reset = useCallback(() => {
    clear();
    setRefreshStamp((stamp) => stamp + 1);
  }, [clear]);

  const changed = useCallback((change: MemoChange) => {
    invalidate(change, label);
    if (change.source === label && localCompletion(change.id, change.masked)) return;
    setRefreshStamp((stamp) => stamp + 1);
  }, [invalidate, label]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const subscription = listen('policy-changed', () => { if (!disposed) reset(); });
    void subscription.catch(() => undefined);
    return () => {
      disposed = true;
      void subscription.then((stop) => stop()).catch(() => undefined);
    };
  }, [reset]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const subscription = listen('schedule-changed', () => {
      if (!disposed) setRefreshStamp((stamp) => stamp + 1);
    });
    void subscription.catch(() => undefined);
    return () => {
      disposed = true;
      void subscription.then((stop) => stop()).catch(() => undefined);
    };
  }, []);

  return { interpretation, refreshStamp, changed, reset };
}

function RailFocus({ stamp, close }: { stamp: number; close: () => void }) {
  const clock = useClock(stamp);
  return <ClockPanel stamp={stamp} clock={clock} onClose={close} />;
}

export function MainWindow({ desktop, initialPage }: {
  desktop: boolean;
  initialPage?: 'schedule' | 'list';
}) {
  const resident = useResident();
  const [scope, setScope] = useState<Scope>('active');
  const [query, setQuery] = useState('');
  const [profile] = useState(readProfile);
  const [page, setPage] = useState<Page>({ kind: desktop ? initialPage ?? 'schedule' : 'list' });
  const [startup, setStartup] = useState<'checking' | 'welcome' | 'ready'>(
    desktop && isTauri() && !profile && !initialPage ? 'checking' : 'ready');
  const [fromWelcome, setFromWelcome] = useState(false);
  const [startupWarning, setStartupWarning] = useState('');
  const [hotkeyAvailable, setHotkeyAvailable] = useState<boolean | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [utility, setUtility] = useState<'focus' | null>(null);
  const [narrow, setNarrow] = useState(() => (window.innerWidth || 1000) < 900);
  const [todayEntry, setTodayEntry] = useState(0);
  const consumeToday = useCallback(() => setTodayEntry(0), []);
  useEffect(() => {
    const compact = window.matchMedia?.('(max-width: 849px)');
    if (!compact) return;
    function adapt() { if (compact.matches) setNarrow(true); }
    function outside(event: Event) {
      if (compact.matches && event.target instanceof Element && !event.target.closest('.mimo-nav,.desk-menu')) {
        setNarrow(true);
      }
    }
    function escape(event: KeyboardEvent) {
      if (compact.matches && event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) {
        const trigger = document.querySelector<HTMLButtonElement>('.mimo-nav .nav-toggle[aria-expanded=true]');
        if (trigger) {
          event.preventDefault();
          trigger.focus({ preventScroll: true });
          setNarrow(true);
        }
      }
    }
    compact.addEventListener?.('change', adapt);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      compact.removeEventListener?.('change', adapt);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  const [todaySelected, setTodaySelected] = useState(true);
  const settingsAnchor = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const home = document.querySelector<HTMLElement>('.nav-settings');
    if (settingsOpen) {
      const current = document.activeElement;
      settingsAnchor.current = current instanceof HTMLElement && current !== document.body && !current.closest('[hidden]')
        ? current : home;
      document.querySelector<HTMLElement>('.preferences-nav [aria-current="page"]')?.focus({ preventScroll: true });
    } else if (settingsAnchor.current) {
      const previous = settingsAnchor.current;
      settingsAnchor.current = null;
      (previous.isConnected && !previous.closest('[hidden]') ? previous : home)?.focus({ preventScroll: true });
    }
  }, [settingsOpen]);
  const input = useRef<HTMLTextAreaElement>(null);
  const editor = useRef<MemoEditorHandle>(null);
  const navigation = useRef(0);
  const scheduleEntries = useRef(0);
  const { busy, error, run } = useWindowAction();
  const { interpretation, refreshStamp, changed, reset } = useWindowInterpretation('main');
  useEffect(() => {
    if (startup !== 'ready' || !desktop) return;
    function settingsShortcut(event: KeyboardEvent) {
      if (event.ctrlKey && !event.altKey && !event.shiftKey && !event.isComposing && !event.repeat
          && event.key.toLowerCase() === 'f' && !document.querySelector('dialog[open]')) {
        const search = document.querySelector<HTMLButtonElement>('.desk-search');
        if (search) { event.preventDefault(); search.click(); }
        return;
      }
      if (!event.ctrlKey || event.altKey || event.shiftKey || event.isComposing || event.repeat
          || event.key !== ',' || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      reset();
      setSettingsOpen((open) => !open);
    }
    window.addEventListener('keydown', settingsShortcut);
    return () => window.removeEventListener('keydown', settingsShortcut);
  }, [startup, desktop, reset]);
  const memoChanged = useCallback((change: MemoChange) => {
    changed(change);
    editor.current?.changed(change);
  }, [changed]);
  const collection = useMemoCollection(scope, query, desktop, memoChanged,
    startup === 'ready' && page.kind !== 'schedule' && page.kind !== 'stats');
  const timing = useTimePrompt(reset);
  const [capture, setCapture] = useState<Capture | null>(null);
  const [captureWarning, setCaptureWarning] = useState('');
  const [focusEntry, setFocusEntry] = useState(profile?.home === 'compose');
  const captureComposer = useComposer((memo) => {
    const finish = () => {
      if (capture) void invoke('return_capture', { captureId: capture.captureId })
        .catch(() => setCaptureWarning('已保存，暂时无法切回原窗口。'));
    };
    const ask = timing.saved(memo, finish);
    reset();
    collection.refresh();
    setCapture(null);
    setCaptureWarning('');
    if (!ask) finish();
  }, interpretation.clear);
  const composer = useComposer((memo, context) => {
    if (!context.organize) { timing.saved(memo); reset(); }
    collection.refresh();
    if (context.organize && !memo.masked) interpretation.begin({
      id: memo.id, rev: memo.rev, actionId: context.actionId, selected: context.selected, reference: context.reference, trigger: 'save',
    });
  }, interpretation.clear, desktop && isTauri());
  const entry = capture ? captureComposer : composer;
  const { notice, leaving, hold, dismiss } = usePinNotice(desktop && startup === 'ready',
    resident.paused || resident.silent || !!utility || !!capture, page.kind === 'stats' && !settingsOpen);
  const exit = useExitGuard(editor, true, composer.draft, captureComposer.draft);
  const handleCapture = useRef<(value: Capture) => void>(() => {});
  useLayoutEffect(() => {
    handleCapture.current = (value) => {
      const previous = editor.current;
      const attempt = ++navigation.current;
      void (async () => {
        if (previous && !(await previous.flush())) return;
        if (attempt !== navigation.current) return;
        setStartup('ready');
        setUtility(null);
        setSettingsOpen(false);
        setPage({ kind: 'schedule' });
        window.dispatchEvent(new Event('mimo:reveal-entry'));
        setScope('active');
        setFocusEntry(true);
        setQuery('');
        if (capture && (captureComposer.draft.text || captureComposer.draft.images.length
          || captureComposer.draft.status === 'failed' || captureComposer.draft.status === 'saving')) {
          setCaptureWarning('已保留上次划词草稿，请先保存。');
          return;
        }
        const selected = value.kind === 'selected' && Boolean(value.text.trim());
        if (!captureComposer.loadPreview(selected ? value.text : '', selected)) return;
        timing.close();
        const kind = !selected && value.kind === 'selected' ? 'empty' : value.kind;
        setCapture({ ...value, kind, text: selected ? value.text : '' });
        setCaptureWarning(selected ? '' : quickStatus[kind]);
      })();
    };
  });
  useEffect(() => {
    if (!desktop || !isTauri()) return;
    return listenForQuickInput((value) => handleCapture.current(value), () => {},
      () => setCaptureWarning('暂时无法接收选区。'), 'main');
  }, [desktop]);
  useLayoutEffect(() => {
    if (!focusEntry || startup !== 'ready' || !input.current) return;
    input.current.focus({ preventScroll: true });
    const end = input.current.value.length;
    input.current.setSelectionRange(end, end);
    setFocusEntry(false);
  }, [focusEntry, startup, page]);

  useEffect(() => {
    if (!desktop || isTauri()) return;
    let active = true;
    void invoke<boolean>('hotkey_available').then((available) => {
      if (active) setHotkeyAvailable(available);
    }).catch(() => {
      if (active) setHotkeyAvailable(false);
    });
    return () => { active = false; };
  }, [desktop]);

  useEffect(() => {
    if (startup !== 'checking') return;
    let current = true;
    void invoke<boolean>('first_run').then((fresh) => {
      if (current) setStartup(fresh === true ? 'welcome' : 'ready');
    }, () => {
      if (current) setStartup('ready');
    });
    return () => { current = false; };
  }, [startup]);

  useLayoutEffect(() => {
    if (page.kind === 'compose' && startup === 'ready') input.current?.focus({ preventScroll: true });
  }, [page, startup]);

  function navigate(next: Page, nextScope = scope) {
    if (next.kind === 'memo' && page.kind === 'memo' && next.id === page.id) return;
    const attempt = ++navigation.current;
    void (async () => {
      if (editor.current && !(await editor.current.flush())) return;
      if (attempt !== navigation.current) return;
      if (next.kind === 'memo') interpretation.clear();
      setScope(nextScope);
      if (scope !== nextScope || next.kind === 'compose') setQuery('');
      setPage(next);
    })();
  }

  const openMemoRequest = useRef<(id: string) => void>(() => {});
  useLayoutEffect(() => {
    openMemoRequest.current = (id) => {
      setStartup('ready');
      setSettingsOpen(false);
      navigate({ kind: 'memo', id }, 'active');
    };
  });

  useEffect(() => {
    if (!desktop || !isTauri()) return;
    let disposed = false;
    const listener = listen<string>('open-memo', ({ payload }) => {
      if (!disposed) openMemoRequest.current(payload);
    }, { target: 'main' });
    void listener.catch(() => undefined);
    return () => {
      disposed = true;
      void listener.then((stop) => stop()).catch(() => undefined);
    };
  }, [desktop]);

  function afterAction(action: Action) {
    collection.refresh();
    if (action === 'archive' || action === 'unarchive' || action === 'trash' || action === 'purge' || action === 'restore') {
      setPage({ kind: 'list' });
    }
  }

  if (startup === 'checking') return <main className="main-window"><p role="status" className="welcome-loading">正在打开 mimo…</p></main>;
  if (startup === 'welcome') return <Welcome onFinish={(home, warning) => {
    setPage({ kind: 'schedule' });
    setFocusEntry(home === 'compose');
    setFromWelcome(true);
    setStartupWarning(warning);
    setStartup('ready');
  }} />;

  const hotkey = isTauri() ? resident.hotkey : hotkeyAvailable;
  const selectedId = page.kind === 'memo' ? page.id : null;
  const panelOpen = page.kind !== 'list';
  const inSchedule = page.kind === 'schedule';
  const inStats = page.kind === 'stats';
  const fromSchedule = page.kind === 'memo' && page.fromSchedule;
  const openSource = (id: string) => navigate({ kind: 'memo', id });

  return (
    <main className="main-window desktop-shell" data-arriving={fromWelcome || undefined}
      onAnimationEnd={fromWelcome ? (event) => {
        if (event.target === event.currentTarget && event.animationName === 'welcome-arrival') setFromWelcome(false);
      } : undefined} data-narrow={narrow} data-screen={settingsOpen ? 'settings' : inStats ? 'stats' : inSchedule ? 'day' : 'notes'}>
      {exit && <ExitDialog key={exit.token} sources={exit.sources} decide={exit.decide} />}
      {notice && !notice.compact && <PinNotice list={notice.list} leaving={leaving} hold={hold} dismiss={dismiss}
        open={pin => { setSettingsOpen(false); navigate({ kind: 'stats', pin }); }} />}
      <Navigation narrow={narrow} unread={!!notice} toggle={() => setNarrow(!narrow)}
        current={utility ?? (settingsOpen ? 'settings' : inStats ? 'stats' : inSchedule ? todaySelected ? 'today' : 'schedule' : 'notes')}
        choose={(next) => {
          if (window.innerWidth < 850) setNarrow(true);
          if (next === 'focus') { setUtility(next); return; }
          if (next === 'stats') { setSettingsOpen(false); navigate({ kind: 'stats' }); return; }
          if (next === 'settings') { reset(); setSettingsOpen(true); return; }
          setSettingsOpen(false);
          if (next === 'notes') { navigate({ kind: 'list' }, 'active'); return; }
          if (next === 'today') {
            setTodaySelected(true);
            setTodayEntry((old) => old + 1);
            if (!inSchedule || page.suggestionEntry) navigate({ kind: 'schedule' }, 'active');
          } else {
            setTodaySelected(false);
            navigate({ kind: 'schedule', suggestionEntry: ++scheduleEntries.current, week: true });
          }
        }} />
      {utility === 'focus' && <RailFocus stamp={refreshStamp} close={() => setUtility(null)} />}
      {inStats && !settingsOpen && <ActivityPane revision={refreshStamp} initialPin={page.pin}
        onInspect={() => setPage({ kind: 'stats' })} />}
      <header className="desk-bar" data-tauri-drag-region>
        <WindowOptions label="Mimo 菜单" icon={<><Mark /><span className="nav-name">Mimo</span></>} className="desk-menu">
          <button type="button" disabled={busy} onClick={() => { setSettingsOpen(false); navigate({ kind: 'compose' }, 'active'); }}><SquarePen size={16} />新建长备忘</button>
          <button type="button" disabled={busy} onClick={() => run('hide_window')}><PanelBottomClose size={16} />收起主窗</button>
        </WindowOptions>
        {!inSchedule && !inStats && !settingsOpen && <button type="button" className="desk-back" onClick={() => navigate({ kind: 'schedule' }, 'active')}><ArrowLeft size={16} />日程</button>}
        {resident.paused && <span role="status">免打扰</span>}
        {hotkey === false && resident.shortcut && !resident.paused && !settingsOpen && <span role="status">
          <button className="desk-back" type="button" onClick={() => setSettingsOpen(true)} title="更改划词快捷键">
            <Settings size={14} />快捷键未启用，可能已被占用。
          </button>
        </span>}
        {!settingsOpen && <button type="button" className="icon-button desk-search" aria-label="搜索" title="搜索备忘 (Ctrl+F)" aria-keyshortcuts="Control+F" onClick={() => {
          navigate({ kind: 'list' }, 'active');
          requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.sidebar input[type=search]')?.focus());
        }}><Search size={18} /></button>}
      </header>
      {startupWarning && <p className="workspace-error" role="status">{startupWarning}
        <button type="button" className="button subtle" onClick={() => setStartupWarning('')}>知道了</button></p>}
      {error && <p className="workspace-error error-text" role="alert">{error}</p>}

      {settingsOpen && <UnderstandingSettings onBack={() => { setSettingsOpen(false); collection.refresh(); }} onChanged={reset} />}
      {inSchedule && !settingsOpen && (
        <ScheduleView refreshStamp={refreshStamp} todayEntry={todayEntry} onTodayShown={consumeToday} onDayState={setTodaySelected}
          countdownMinutes={resident.countdownMinutes}
          archive={<ArchiveShelf onChange={() => { collection.refresh(); reset(); }}
            onRead={(id) => navigate({ kind: 'memo', id, fromSchedule: true }, 'archived')} />}
          quickNote={<>
            {timing.panel}
            {capture && <div className="capture-label">
              <span>{capture.kind === 'selected' ? '来自选区' : '随手记'}{composer.draft.text || composer.draft.images.length ? ' · 原草稿已保留' : ''}</span>
              <button className="button subtle" type="button" disabled={entry.draft.status === 'saving'} onClick={() => {
                if (!captureComposer.discard()) return;
                setCapture(null);
                setCaptureWarning('');
                void invoke('return_capture', { captureId: capture.captureId }).catch(() => {});
              }}>取消</button></div>}
            <DeskEntry controller={entry} input={input} status={captureWarning} /></>}
          suggestionEntry={page.suggestionEntry} requestWeek={page.week}
          onWeekShown={() => setPage(current => current.kind === 'schedule' ? { ...current, week: false } : current)}
          onSource={(id) => navigate({ kind: 'memo', id, fromSchedule: true }, 'active')}
          onCompose={() => navigate({ kind: 'compose' }, 'active')} />
      )}
      {!inSchedule && !inStats && <div className="main-workspace" data-panel-open={panelOpen} hidden={settingsOpen}>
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
            <MemoEditor key={selectedId} id={selectedId} editorRef={editor} onSaved={collection.refresh}
              backLabel={fromSchedule ? '返回日程' : '返回列表'}
              onBack={() => navigate({ kind: fromSchedule ? 'schedule' : 'list' })}
              onAction={afterAction} interpretation={interpretation} onSource={openSource} />
          ) : scope !== 'active' ? (
            <div className="detail-empty"><ArchiveRestore size={24} aria-hidden="true" /><p>选择一条备忘查看正文。</p></div>
          ) : (
            <section className="main-compose" aria-labelledby="compose-title">
              {panelOpen && <button type="button" className="button subtle back-button mobile-back" onClick={() => navigate({ kind: 'list' })}><ArrowLeft size={17} />返回列表</button>}
              <h2 id="compose-title">新建备忘</h2>
              <p>文字和图片都保存在这台电脑上。</p>
              <Composer controller={composer} inputRef={input} labelledBy="compose-title" disabled={!desktop} previewActive={!settingsOpen}
                refreshStamp={refreshStamp} interpretation={interpretation} onSource={openSource} />
            </section>
          )}
        </div>
      </div>}
    </main>
  );
}

export function QuickWindow({ initialMode = 'quick' }: { initialMode?: 'capsule' | 'quick' }) {
  const [session, setSession] = useState<{ kind: Capture['kind']; retained: boolean } | null>(null);
  const [listenerError, setListenerError] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewActive, setPreviewActive] = useState(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const editor = useRef<MemoEditorHandle>(null);
  const navigation = useRef(0);
  const { busy, error, clearError, run } = useWindowAction();
  const { interpretation, refreshStamp, changed } = useWindowInterpretation('quick');
  const clearInterpretation = interpretation.clear;
  const modeChanged = useCallback(() => {
    editor.current?.revoke();
    setPreviewActive(true);
  }, []);
  const view = useFloatMode(modeChanged, initialMode);
  const { setClockOpen } = view;
  const memoChanged = useCallback((change: MemoChange) => {
    changed(change);
    editor.current?.changed(change);
  }, [changed]);
  const collection = useMemoCollection('active', '', true, memoChanged, view.mode === 'quick' && !selectedId);
  const { refresh } = collection;
  const composer = useComposer((memo, context) => {
    refresh();
    if (context.organize && !memo.masked) interpretation.begin({
      id: memo.id, rev: memo.rev, actionId: context.actionId, selected: context.selected, reference: context.reference, trigger: 'save',
    });
  }, interpretation.clear);
  const { loadPreview } = composer;
  useExitGuard(editor, false, composer.draft);

  const displayComposer = useCallback((capture: Capture | null) => {
    const attempt = ++navigation.current;
    const previous = editor.current;
    previous?.revoke();
    setClockOpen(false);
    // A dismiss is not a schedule change. Keep the compact view warm.
    clearInterpretation();
    setPreviewActive(capture !== null);
    clearError();

    void (async () => {
      if (previous && !(await previous.flush())) return;
      if (attempt !== navigation.current) return;
      const selected = capture?.kind === 'selected';
      const replaced = loadPreview(selected ? capture.text : '', selected);
      setSelectedId(null);
      setSession(capture ? { kind: capture.kind, retained: !replaced } : null);
      if (capture) refresh();
    })();
  }, [clearError, clearInterpretation, loadPreview, refresh, setClockOpen]);

  useEffect(() => listenForQuickInput(
    displayComposer,
    () => displayComposer(null),
    () => setListenerError(true),
  ), [displayComposer]);

  useLayoutEffect(() => {
    if (view.mode === 'quick' && previewActive && !selectedId) input.current?.focus({ preventScroll: true });
  }, [session, selectedId, view.mode, previewActive]);

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || document.querySelector('dialog[open]')) return;
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      editor.current?.revoke();
      clearInterpretation();
      run('hide_window');
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [clearInterpretation, run]);

  const status = listenerError ? '快记暂时无法接收选区，可以手动输入。' : session?.retained
    ? '保留了上次待保存的草稿。' : session && quickStatus[session.kind];

  async function openSource(id: string) {
    if (id === selectedId) return;
    const attempt = ++navigation.current;
    editor.current?.revoke();
    if (editor.current && !(await editor.current.flush())) return;
    if (attempt !== navigation.current) return;
    interpretation.clear();
    setSelectedId(id);
  }

  function openMemo(memo: Memo) {
    openSource(memo.id);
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

  async function nativeAction(action: 'open_main' | 'hide_window', sourceId?: string) {
    editor.current?.revoke();
    interpretation.clear();
    if (action === 'open_main' && editor.current && !(await editor.current.flush())) return;
    run(action, action === 'open_main' ? sourceId ?? selectedId ?? undefined : undefined);
  }

  return (
    <FloatingWindow view={view} stamp={refreshStamp} busy={busy} error={error} selectedId={selectedId}
      onMain={(id) => void nativeAction('open_main', id)} onHide={() => void nativeAction('hide_window')}>
      {selectedId ? (
        <MemoEditor key={selectedId} id={selectedId} quick editorRef={editor} onBack={returnToComposer} onSaved={collection.refresh}
          onAction={afterAction} interpretation={interpretation} onSource={openSource} />
      ) : (view.mode === 'quick' || session || composer.draft.text || composer.draft.images.length > 0) && (
        <div className="quick-home">
          <section className="quick-compose" aria-labelledby="quick-title">
            <h2 id="quick-title" className="sr-only">快记内容</h2>
            {view.mode === 'quick' && <p className="quick-status" role="status">{status || quickStatus.manual}</p>}
            <Composer controller={composer} inputRef={input} labelledBy="quick-title" placeholder={view.mode === 'wide' ? '随手记…' : undefined} previewActive={view.mode === 'wide' || (previewActive && view.mode === 'quick')}
              refreshStamp={refreshStamp} interpretation={interpretation} onSource={openSource} showPaste={view.mode === 'quick' && session?.kind !== 'selected'} />
          </section>
          {view.mode === 'quick' && <section className="quick-recent" aria-labelledby="recent-title">
            <h2 id="recent-title">备忘</h2>
            <MemoList memos={collection.memos} selectedId={null} compact onSelect={openMemo}
              empty={collection.error ? <><p>暂时无法读取备忘。</p><button type="button" className="button subtle" onClick={collection.refresh}>重新读取</button></>
                : collection.ready ? '还没有备忘。' : '正在读取备忘…'} />
          </section>}
        </div>
      )}
    </FloatingWindow>
  );
}
