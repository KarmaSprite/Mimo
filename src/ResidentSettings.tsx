import { useEffect, useRef, useState } from 'react';
import { setResident, useResident, type Resident } from './resident';

function names(text: string) {
  return Array.from(new Set(text.split(/[,，、\n]/).map((item) => item.trim()).filter(Boolean)));
}
const shortcuts = ['Alt+Q', 'Alt+W', 'Alt+M', 'Ctrl+Shift+Q', 'Ctrl+Shift+M'];

function GlassClarity({ value, save }: { value: number; save: (clarity: number) => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<number>();
  useEffect(() => {
    const field = input.current;
    const shell = field?.closest<HTMLElement>('.desktop-shell');
    if (!field) return;
    function reset() { shell?.style.removeProperty('--clarity'); }
    // The native change event commits once when the thumb is released.
    function commit() {
      if (!field) return;
      void save(field.valueAsNumber).finally(() => { reset(); setPreview(undefined); });
    }
    field.addEventListener('change', commit);
    return () => { field.removeEventListener('change', commit); reset(); };
  }, [save]);
  const current = preview ?? value;
  const caption = current === 100 ? '直透' : `${current}%`;
  return <label className="glass-clarity">玻璃通透度
    <input type="range" min="0" max="100" step="5" ref={input} aria-label="玻璃通透度"
      value={current} aria-valuetext={caption} onChange={(event) => {
        const next = event.currentTarget.valueAsNumber;
        event.currentTarget.closest<HTMLElement>('.desktop-shell')?.style.setProperty('--clarity', String(next / 100));
        setPreview(next);
      }} />
    <span>{caption}</span>
  </label>;
}

export function ResidentSettings() {
  const value = useResident();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [games, setGames] = useState<string>();
  const [ignored, setIgnored] = useState<string>();
  async function change(patch: Partial<Resident>) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      await setResident(patch);
      if (patch.games) { setGames(undefined); setIgnored(undefined); }
    } catch (reason) {
      setError(reason === 'invalid_application' ? '请只填应用文件名，包含 .exe，多个名称用逗号隔开。' : '无法保存桌面设置，请重试。');
    } finally { setBusy(false); }
  }
  const shortcutConflict = !value.paused && !value.hotkey && value.shortcut;
  return <fieldset className="resident-settings" disabled={busy}>
    <legend>外观与桌面</legend>
    <label>主题<select value={value.theme} onChange={(event) => void change({ theme: event.target.value as Resident['theme'] })}>
      <option value="dark">深色</option><option value="light">浅色</option><option value="system">跟随系统</option>
    </select></label>
    <label>主窗和悬浮窗使用毛玻璃<input type="checkbox" checked={value.glass} onChange={() => void change({ glass: !value.glass })} /></label>
    {value.glass && <GlassClarity value={value.clarity} save={(clarity) => change({ clarity })} />}
    <label>减少动态效果<input type="checkbox" checked={value.reduced} onChange={() => void change({ reduced: !value.reduced })} /></label>
    <label>常驻桌面胶囊<input type="checkbox" checked={value.floating} onChange={() => void change({ floating: !value.floating })} /></label>
    <label>点到其他窗口时保持展开<input type="checkbox" checked={value.pinned} onChange={() => void change({ pinned: !value.pinned })} /></label>
    <label>快记快捷键<select value={value.shortcut} onChange={(event) => void change({ shortcut: event.target.value })}>
      {[...new Set([...shortcuts, value.shortcut])].filter(Boolean).map((key) => <option key={key} value={key}>{key}</option>)}
      <option value="">停用</option>
    </select></label>
    {shortcutConflict && <p role="alert" className="error-text">{value.shortcut} 不可用，请改键或从托盘打开快记。</p>}
    <label>暂停悬浮窗、提醒和快捷键<input type="checkbox" checked={value.manual} onChange={() => void change({ manual: !value.manual })} /></label>
    {value.releaseFailed && <p role="alert" className="error-text">快捷键尚未释放，mimo 已暂停划词。可彻底退出后重试。</p>}
    <label>全屏视频与演示<select value={value.fullscreenPolicy}
      onChange={(event) => void change({ fullscreenPolicy: event.target.value as Resident['fullscreenPolicy'] })}>
      <option value="hide">隐藏并暂停快捷键</option>
      <option value="silent">只静音提醒</option>
      <option value="ignore">保持原样</option>
    </select></label>
    <details>
      <summary>游戏与应用例外</summary>
      <p>只填文件名，如 demo.exe。多个名称用逗号隔开。例外优先。</p>
      <label>进入时隐藏并暂停<input value={games ?? value.games.join(', ')} onChange={(event) => setGames(event.target.value)} /></label>
      <label>始终保持原样<input value={ignored ?? value.exceptions.join(', ')} onChange={(event) => setIgnored(event.target.value)} /></label>
      <button type="button" className="button subtle" disabled={games === undefined && ignored === undefined} onClick={() => void change({
        games: games === undefined ? value.games : names(games),
        exceptions: ignored === undefined ? value.exceptions : names(ignored),
      })}>保存应用列表</button>
    </details>
    <p>托盘单击展开日程，右键可打开快记或彻底退出。暂停和专注期间，错过的提醒会保留在番茄钟里。需要系统免打扰时请按 Win + N 手动开启。</p>
    {error && <p className="error-text" role="alert">{error}</p>}
  </fieldset>;
}
