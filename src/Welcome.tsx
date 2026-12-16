import { Choice } from './Choice';
import { ArrowLeft, ArrowRight, BookOpen, CalendarDays, Check, FileText } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { setResident, useResident } from './resident';
import { writePolicy } from './understanding';
import { defaultProfile, homeNames, questions, readProfile, roles, routines, saveProfile, type Profile } from './welcomeProfile';
import './welcome.css';

const choices = [
  { title: '随手记点东西', icon: FileText, home: 'compose', routine: 'free' },
  { title: '安排每天的时间', icon: CalendarDays, home: 'schedule', routine: 'daytime' },
  { title: '兼顾课程与生活', icon: BookOpen, home: 'schedule', routine: 'study' },
] as const;

function Preferences({ value, onChange }: { value: Profile; onChange: (profile: Profile) => void }) {
  return <>
    <label>首页<Choice value={value.home} onChange={(event) => onChange({ ...value, home: event.target.value as Profile['home'] })}>
      {Object.entries(homeNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </Choice></label>
    <label>身份（选填）<Choice value={value.role} onChange={(event) => onChange({ ...value, role: event.target.value as Profile['role'] })}>
      {Object.entries(roles).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </Choice></label>
    <label>调整安排的默认时段<Choice value={value.routine} onChange={(event) => onChange({ ...value, routine: event.target.value as Profile['routine'] })}>
      {Object.entries(routines).map(([id, routine]) => <option key={id} value={id}>{routine.name}</option>)}
    </Choice></label>
    <label>追问方式<Choice value={value.questions} onChange={(event) => onChange({ ...value, questions: event.target.value as Profile['questions'] })}>
      {Object.entries(questions).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </Choice></label>
  </>;
}

export function HomeSettings() {
  const [profile, setProfile] = useState(() => readProfile() ?? defaultProfile);
  const [error, setError] = useState(false);
  return <fieldset className="resident-settings">
    <legend>首页与使用偏好</legend>
    <Preferences value={profile} onChange={(next) => {
      if (saveProfile(next)) { setProfile(next); setError(false); }
      else setError(true);
    }} />
    {error && <p role="alert" className="error-text">偏好保存失败，请重试。</p>}
  </fieldset>;
}

const headings = ['你想怎么用 Mimo？', '想怎么安排一天？', '你的记录保存在这台电脑上'];
const intros = ['选一个起点，随时可以改。', '先用这些设置试试，之后随时能改。', '无需注册。你可以只在本地记录和整理备忘。'];
const descriptions = ['想到什么就记下，打开后直接输入。', '先看今天的安排，再把待办放进空档。', '把课表和生活安排放在一起看。'];

export function Welcome({ onFinish }: { onFinish: (home: Profile['home'], warning: string) => void }) {
  const resident = useResident();
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState<'back' | 'forward' | 'first'>('first');
  const [intent, setIntent] = useState(0);
  const [profile, setProfile] = useState<Profile>({ ...defaultProfile, home: 'compose' });
  const [floating, setFloating] = useState<boolean>();
  const [cloud, setCloud] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [step]);

  function move(delta: -1 | 1) {
    if (busy || step + delta < 0 || step + delta >= headings.length) return;
    setError('');
    setDirection(delta === 1 ? 'forward' : 'back');
    setStep(step + delta);
  }

  function finish(next: Profile, warning = '') {
    const saved = saveProfile(next);
    onFinish(next.home, warning + (saved ? '' : '偏好未能保存，下次启动可能需要重新选择。'));
  }
  async function apply() {
    if (busy) return;
    setBusy(true);
    setError('');
    if (cloud) {
      try {
        await writePolicy({ mode: 'manual', dailyLimit: 5, follow: false, autoAdd: false });
      } catch {
        setError('授权未能确认。可以取消勾选继续，并在设置中核对。');
        setBusy(false);
        return;
      }
    }
    if (floating !== undefined && floating !== resident.floating) {
      try { await setResident({ floating }); }
      catch { finish(profile, '悬浮窗设置失败，可在设置中重试。'); return; }
    }
    finish(profile);
  }

  return <main className="main-window welcome" data-step={step} data-direction={direction}>
    <div className="welcome-scene" aria-hidden="true" />
    <header className="welcome-header" data-tauri-drag-region>
      <div className="brand" data-tauri-drag-region><span className="brand-mark" aria-hidden="true" data-tauri-drag-region />Mimo</div>
      <button type="button" className="button subtle" disabled={busy} onClick={() => finish({ ...defaultProfile, home: 'compose' })}>跳过</button>
    </header>
    <div className="welcome-scroll" ref={scroll}>
      <section className="welcome-content" aria-labelledby="welcome-heading" onKeyDown={(event) => {
        if (event.key === 'Escape' && step > 0 && !busy && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.preventDefault();
          move(-1);
        }
      }}>
        <div className="welcome-path" aria-hidden="true">{headings.map((title, index) =>
          <i key={title} data-current={index === step} data-past={index < step} />)}</div>
        <div key={step} className="welcome-page">
        <span className="sr-only">第 {step + 1} 步，共 3 步</span>
        <h1 id="welcome-heading" ref={heading} tabIndex={-1}>{headings[step]}</h1>
        <p className="welcome-subtitle">
          {intros[step]}
        </p>
        {step === 0 && <fieldset className="welcome-choices" aria-label="常用场景" data-choice={intent}>
          {choices.map(({ title, icon: Icon, home, routine }, index) => <label key={title} data-chosen={intent === index}>
            <Icon className="welcome-icon" strokeWidth={1.5} aria-hidden="true" /><span>{title}<small>{descriptions[index]}</small></span>
            <input type="radio" name="intent" aria-label={title} checked={intent === index} onChange={() => {
              setIntent(index); setProfile({ ...profile, home, routine });
            }} />
            <Check className="welcome-check" strokeWidth={3} aria-hidden="true" />
          </label>)}
          <div className="welcome-selection" style={{ transform: 'translateY(' + intent * 100 + '%)' }} aria-hidden="true" />
          <span className="welcome-preview sr-only" aria-live="polite">{profile.home === 'schedule' ? '日程首页，默认时段 ' + routines[profile.routine].name : '随手记首页'}</span>
        </fieldset>}
        {step === 1 && <fieldset className="resident-settings welcome-options" aria-label="使用偏好">
          <Preferences value={profile} onChange={setProfile} />
          <label>关闭主窗后显示悬浮窗<input className="mimo-switch" type="checkbox" checked={floating ?? resident.floating} onChange={(event) => setFloating(event.target.checked)} /></label>
        </fieldset>}
        {step === 2 && <fieldset className="welcome-consent" disabled={busy} aria-label="使用说明和可选授权">
          <label><input type="checkbox" checked={profile.readGuide} onChange={(event) => setProfile({ ...profile, readGuide: event.target.checked })} />
            <span>我已了解本地使用说明<small>遮挡只隐藏画面，原文和备份仍为明文。Windows 听写需手动开启，由微软联网处理语音。</small></span>
          </label>
          <label><input type="checkbox" checked={cloud} onChange={(event) => setCloud(event.target.checked)} />
            <span>允许手动整理时使用 DeepSeek<small>仅当主动整理复杂文字时，Mimo 才会把理解所需的文字发送给 DeepSeek，每天最多 5 次。图片和遮挡内容留在本机。可在设置中撤回云授权，已发送的内容无法收回。</small></span>
          </label>
        </fieldset>}
        {error && <p role="alert" className="error-text">{error}</p>}
        <footer>
          {step > 0 && <button type="button" className="button subtle" disabled={busy} onClick={() => move(-1)}><ArrowLeft size={17} aria-hidden="true" />上一步</button>}
          {step < 2 ? <button type="button" className="button primary" onClick={() => move(1)}>继续 <ArrowRight size={20} aria-hidden="true" /></button>
            : <button type="button" className="button primary" disabled={busy} onClick={() => void apply()}>{busy ? '正在保存…' : cloud ? '授权并开始' : '仅在本地使用'}</button>}
        </footer>
        </div>
      </section>
    </div>
  </main>;
}
