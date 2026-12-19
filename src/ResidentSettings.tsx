import { Choice } from './Choice';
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
    if (!field) return;
    const shell = field.closest<HTMLElement>('.desktop-shell');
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
  const caption = current === 100 ? '直透' : current === 0 ? '实色' : `${current}%`;
  return <label className="glass-clarity">玻璃通透度
    <input type="range" min="0" max="100" step="5" ref={input} aria-label="玻璃通透度"
      value={current} style={{ backgroundSize: current + '% 100%' }} aria-valuetext={caption} onChange={(event) => {
        const next = event.currentTarget.valueAsNumber;
        event.currentTarget.closest<HTMLElement>('.desktop-shell')?.style.setProperty('--clarity', String(next / 100));
        setPreview(next);
      }} />
    <span>{caption}</span>
  </label>;
}

function Minutes({ label, value, save }: {
  label: string;
  value: number;
  save: (minutes: number) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string>();
  const invalid = draft !== undefined && (!/^\d+$/.test(draft) || +draft < 1 || +draft > 180);
  return <label>{label}
    <span className="float-minutes">
      {invalid && <small className="error-text" role="alert">请填 1 到 180 的整数</small>}
      <input type="number" min={1} max={180} step={1} required value={draft ?? value} aria-label={label}
        aria-invalid={invalid}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            if (!invalid && event.currentTarget.validity.valid) event.currentTarget.blur();
          }
          if (event.key === 'Escape') { event.stopPropagation(); setDraft(undefined); }
        }}
        onBlur={(event) => {
          const input = event.currentTarget;
          if (!invalid && input.validity.valid && input.valueAsNumber !== value) void save(input.valueAsNumber);
          setDraft(undefined);
        }} />分钟
    </span>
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
    <h3 className="preference-heading">显示</h3>
    <label>主题<Choice value={value.theme} onChange={(event) => void change({ theme: event.target.value as Resident['theme'] })}>
      <option value="dark">深色</option><option value="light">浅色</option><option value="system">跟随系统</option>
    </Choice></label>
    <label>关闭主窗后显示悬浮窗<input type="checkbox" checked={value.floating} onChange={() => void change({ floating: !value.floating })} /></label>
    {value.floating && <>
      <label>悬浮窗显示方式<Choice value={value.floatLayer}
        onChange={(event) => void change({ floatLayer: event.target.value as Resident['floatLayer'] })}>
        <option value="desktop">仅桌面</option>
        <option value="smart">智能浮现</option>
        <option value="always">始终置顶</option>
      </Choice></label>
    </>}
    <label>悬浮窗使用毛玻璃<input type="checkbox" checked={value.glass} onChange={() => void change({ glass: !value.glass })} /></label>
    {value.glass && <GlassClarity value={value.clarity} save={(clarity) => change({ clarity })} />}
    {value.glass && value.glassUnavailable && <p role="status">
      系统暂时无法显示磨砂，已使用实色背景。重新开启毛玻璃可重试。
    </p>}
    {value.glass && !value.glassUnavailable && value.clarity !== 100 && <p className="glass-system-status" role="status">
      系统已减少透明效果，当前为实色。
      <button className="button subtle" type="button" onClick={() => void change({ clarity: 100 })}>仅 Mimo 直透</button>
    </p>}
    <label>减少动态效果<input type="checkbox" checked={value.reduced} onChange={() => void change({ reduced: !value.reduced })} /></label>
    {value.floating && <>
      {value.floatLayer === 'smart' && <>
        <Minutes label="提前浮现" value={value.riseMinutes} save={(riseMinutes) => change({ riseMinutes })} />
        <label>浮现后<Choice value={value.holdAfterRise ? 'keep' : 'return'}
          onChange={(event) => void change({ holdAfterRise: event.target.value === 'keep' })}>
          <option value="return">5 秒后回到桌面</option>
          <option value="keep">保留置顶</option>
        </Choice></label>
      </>}
      <label>上课和下课倒计时<input type="checkbox" checked={value.countdownMinutes > 0}
        onChange={() => void change({ countdownMinutes: value.countdownMinutes ? 0 : 10 })} /></label>
      {value.countdownMinutes > 0 && <Minutes label="提前显示倒计时" value={value.countdownMinutes}
        save={(countdownMinutes) => change({ countdownMinutes })} />}
    </>}
    <label>点到其他窗口时保持展开<input type="checkbox" checked={value.pinned} onChange={() => void change({ pinned: !value.pinned })} /></label>
    <h3 className="preference-heading">划词与记录</h3>
    <p className="preference-hint">在其他应用里选中文字，按快捷键带到右侧备忘。</p>
    <label>划词快捷键<Choice value={value.shortcut} onChange={(event) => void change({ shortcut: event.target.value })}>
      {[...new Set([...shortcuts, value.shortcut])].filter(Boolean).map((key) => <option key={key} value={key}>{key}</option>)}
      <option value="">停用</option>
    </Choice></label>
    {shortcutConflict && <p role="alert" className="error-text">{value.shortcut} 不可用，请更换快捷键。</p>}
    <h3 className="preference-heading">全屏与暂停</h3>
    <label>暂停悬浮窗、提醒和快捷键<input type="checkbox" checked={value.manual} onChange={() => void change({ manual: !value.manual })} /></label>
    {value.releaseFailed && <p role="alert" className="error-text">快捷键尚未释放，mimo 已暂停划词。可彻底退出后重试。</p>}
    <label>全屏视频与演示<Choice value={value.fullscreenPolicy}
      onChange={(event) => void change({ fullscreenPolicy: event.target.value as Resident['fullscreenPolicy'] })}>
      <option value="hide">隐藏并暂停快捷键</option>
      <option value="silent">只静音提醒</option>
      <option value="ignore">保持原样</option>
    </Choice></label>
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
    {error && <p className="error-text" role="alert">{error}</p>}
  </fieldset>;
}
