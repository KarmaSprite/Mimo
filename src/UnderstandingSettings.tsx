import { invoke, isTauri } from '@tauri-apps/api/core';
import { BackupSettings } from './BackupSettings';
import { CourseImportSettings } from './CourseImportSettings';
import { HomeSettings } from './Welcome';
import { ResidentSettings } from './ResidentSettings';
import { GreetingSettings } from './Greetings';
import { ArrowLeft, ShieldCheck, SlidersHorizontal, CalendarDays, HardDrive, Home, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { readPolicy, writePolicy, type Policy, type PolicyInfo } from './understanding';

const modes = [
  { value: 'local', label: '仅本地', description: '保存与整理都在本机处理。' },
  { value: 'manual', label: '仅手动', description: '主动点击整理时，复杂文字可使用 DeepSeek。' },
  { value: 'hybrid', label: '智能混合', description: '保存或主动整理复杂文字时，可使用 DeepSeek。' },
] as const;

export function UnderstandingSettings({ onBack, onChanged }: { onBack: () => void; onChanged: () => void }) {
  const [policy, setPolicy] = useState<PolicyInfo | null>(null);
  const [mode, setMode] = useState<Policy['mode']>('local');
  const [limit, setLimit] = useState('0');
  const [follow, setFollow] = useState(false);
  const [autoAdd, setAutoAdd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  const writing = useRef(false);

  function show(value: PolicyInfo) {
    setPolicy(value);
    setMode(value.mode);
    setLimit(String(value.dailyLimit));
    setFollow(value.follow);
    setAutoAdd(value.autoAdd);
  }

  useEffect(() => {
    let current = true;
    setError('');
    void readPolicy().then((value) => {
      if (current) show(value);
    }, () => {
      if (current) setError('无法读取本地设置，请重试。');
    });
    return () => { current = false; };
  }, [attempt]);

  async function persist(input: Policy, revoked = false) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      show(await writePolicy(input));
      setMessage(revoked ? '已撤回云授权。' : '设置已保存。');
      onChanged();
    } catch {
      setError('设置未能保存，请重试。');
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  const validLimit = /^\d{1,3}$/.test(limit) && Number(limit) <= 100;
  const dirty = policy && (mode !== policy.mode || Number(limit) !== policy.dailyLimit || follow !== policy.follow || autoAdd !== policy.autoAdd);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (policy && validLimit) void persist({ mode, dailyLimit: Number(limit), follow, autoAdd });
  }

  const sections = [
    ['appearance', '外观与桌面', SlidersHorizontal],
    ['home', '首页与偏好', Home],
    ['courses', '导入课表', CalendarDays],
    ['backups', '导入与备份', HardDrive],
    ['intelligence', '智能理解', Sparkles],
  ] as const;
  const [section, setSection] = useState<string>('appearance');
  return (
    <section className="understanding-settings" aria-labelledby="settings-title" onKeyDown={(event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && !busy) {
        if (event.currentTarget.querySelector('.course-progress, [aria-expanded=true], [role=alert]')) return;
        event.preventDefault();
        onBack();
      }
    }}>
      <header className="preferences-title">
        <button type="button" aria-label="返回" title="返回" className="icon-button back-button" disabled={busy} onClick={onBack}><ArrowLeft size={19} /><span className="sr-only">返回</span></button>
        <h1 id="settings-title">设置</h1>
      </header>
      <nav className="preferences-nav" aria-label="设置类别" onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey) return;
        if (!['ArrowLeft','ArrowRight','ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
        event.preventDefault();
        const entries = [...event.currentTarget.querySelectorAll('button')];
        const current = entries.indexOf(event.target as HTMLButtonElement);
        const direction = ['ArrowUp','ArrowLeft'].includes(event.key) ? -1 : 1;
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1 :
          (current + direction + entries.length) % entries.length;
        entries[index]?.focus();
        entries[index]?.click();
      }}>
        {sections.map(([key, label, Icon]) => <button type="button" className="button subtle" key={key}
          aria-current={section === key ? 'page' : undefined} aria-controls={'settings-' + key}
          onClick={() => setSection(key)}><Icon size={17} />{label}</button>)}
      </nav>
      <div id="settings-appearance" className="preferences-pane" hidden={section !== 'appearance'}>
        <ResidentSettings />
        <GreetingSettings />
      </div>
      <div id="settings-home" className="preferences-pane" hidden={section !== 'home'}><HomeSettings /></div>
      <div id="settings-courses" className="preferences-pane" hidden={section !== 'courses'}><CourseImportSettings /></div>
      <div id="settings-backups" className="preferences-pane" hidden={section !== 'backups'}><BackupSettings /></div>
      <div id="settings-intelligence" className="preferences-pane" hidden={section !== 'intelligence'}>
      <h2>智能理解设置</h2>
      {error && <p className="error-text" role="status">{error}</p>}
      {!policy && !error && <p role="status">正在读取设置…</p>}
      {!policy && error && <button type="button" className="button subtle" onClick={() => retry((value) => value + 1)}>重新读取</button>}
      {policy && <form noValidate onSubmit={submit}>
        <fieldset disabled={busy} className="settings-options">
          <legend>理解方式</legend>
          {modes.map((option) => (
            <label className="settings-option" key={option.value}>
              <input type="radio" name="interpretation-mode" value={option.value} checked={mode === option.value} onChange={() => setMode(option.value)} />
              <span><strong>{option.label}</strong><small>{option.description}</small></span>
            </label>
          ))}
        </fieldset>

        <div className="policy-disclosure">
          <ShieldCheck size={19} aria-hidden="true" />
          <p>获得授权后，只有本次理解所需的原文会发送给 DeepSeek。遮挡内容、图片和全部备忘历史留在本地。已经发送的内容无法撤回。</p>
        </div>

        <label className="settings-limit"><span>每天最多云请求次数</span>
          <input aria-label="每天最多云请求次数" inputMode="numeric" type="number" min={0} max={100} step={1} value={limit}
            onChange={(event) => setLimit(event.currentTarget.value)} disabled={busy} aria-invalid={!validLimit} required />
        </label>
        {!validLimit && <p className="error-text" role="alert">请输入 0 到 100 的整数。</p>}
        <p className="proposal-meta">今天已用 {policy.used} 次。限额为 0 时只做本地理解。{!policy.configured && '尚未配置 DeepSeek。'}{policy.configured && !policy.online && '当前离线。'}</p>

        <fieldset disabled={busy} className="settings-options">
          <legend>单项自动处理</legend>
          <label className="settings-option">
            <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.currentTarget.checked)} />
            <span><strong>自动跟随原文</strong><small>编辑原文时，可同步唯一、无冲突且未手动改过的已关联事项。</small></span>
          </label>
          <label className="settings-option">
            <input type="checkbox" checked={autoAdd} onChange={(event) => setAutoAdd(event.currentTarget.checked)} />
            <span><strong>自动新增明确事项</strong><small>只新增时间准确、无歧义且无冲突的单项，完成后可撤销。</small></span>
          </label>
        </fieldset>

        <div className="settings-actions">
          {policy.mode !== 'local' && <button type="button" className="button subtle" disabled={busy} onClick={() => {
            void persist({ mode: 'local', dailyLimit: policy.dailyLimit, follow: policy.follow, autoAdd: policy.autoAdd }, true);
          }}>撤回云授权</button>}
          <button type="submit" className="button primary" disabled={busy || !validLimit || !dirty}>保存设置</button>
          {message && <span role="status">{message}</span>}
        </div>
      </form>}
      </div>
      {isTauri() && <div className="settings-actions preferences-exit">
        <small>{import.meta.env.MIMO_VERSION}</small>
        <button type="button" className="button subtle" disabled={busy} onClick={() => {
          void invoke('request_exit').catch(() => { setSection('intelligence'); setError('退出失败，请从托盘重试。'); });
        }}>彻底退出</button>
      </div>}
    </section>
  );
}
