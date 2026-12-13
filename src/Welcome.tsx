import { BookOpen, CalendarDays, ChevronRight, FilePenLine, ShieldCheck } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { setResident, useResident } from './resident';
import { writePolicy } from './understanding';
import { dayLabel, localDay } from './ScheduleEditor';
import { defaultProfile, homeNames, questions, readProfile, roles, routines, saveProfile, type Profile } from './welcomeProfile';
import './welcome.css';

const choices = [
  { title: '随手记点东西', icon: FilePenLine, home: 'compose', routine: 'free' },
  { title: '安排每天的时间', icon: CalendarDays, home: 'schedule', routine: 'daytime' },
  { title: '兼顾课程与生活', icon: BookOpen, home: 'schedule', routine: 'study' },
] as const;

function Preferences({ value, onChange }: { value: Profile; onChange: (profile: Profile) => void }) {
  return <>
    <label>首页<select value={value.home} onChange={(event) => onChange({ ...value, home: event.target.value as Profile['home'] })}>
      {Object.entries(homeNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    <label>身份（选填）<select value={value.role} onChange={(event) => onChange({ ...value, role: event.target.value as Profile['role'] })}>
      {Object.entries(roles).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    <label>调整安排的默认时段<select value={value.routine} onChange={(event) => onChange({ ...value, routine: event.target.value as Profile['routine'] })}>
      {Object.entries(routines).map(([id, routine]) => <option key={id} value={id}>{routine.name}</option>)}
    </select></label>
    <label>追问方式<select value={value.questions} onChange={(event) => onChange({ ...value, questions: event.target.value as Profile['questions'] })}>
      {Object.entries(questions).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select></label>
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
    <p>下次启动会打开所选首页。身份仅保存在本机，所有功能都可使用。</p>
    {error && <p role="alert" className="error-text">偏好保存失败，请重试。</p>}
  </fieldset>;
}

const headings = ['你想怎么用 mimo？', '想怎么安排一天？', '你的记录保存在这台电脑上'];
const intros = ['选个起点，之后可以在设置中更改。', '身份可以留空，所有功能都能使用。', '无需注册。仅本地模式也能保存和整理备忘。'];

export function Welcome({ onFinish }: { onFinish: (home: Profile['home'], warning: string) => void }) {
  const resident = useResident();
  const [step, setStep] = useState(0);
  const [intent, setIntent] = useState(0);
  const [profile, setProfile] = useState<Profile>({ ...defaultProfile, home: 'compose' });
  const [floating, setFloating] = useState<boolean>();
  const [cloud, setCloud] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, [step]);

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
      catch { finish(profile, '桌面胶囊设置失败，可在设置中重试。'); return; }
    }
    finish(profile);
  }

  return <main className="main-window welcome">
    <header className="main-header">
      <div className="brand"><span className="brand-mark" aria-hidden="true" />mimo</div>
      <button type="button" className="button subtle" disabled={busy} onClick={() => finish({ ...defaultProfile, home: 'compose' })}>跳过</button>
    </header>
    <div className="welcome-scroll">
      <section className="welcome-content" aria-labelledby="welcome-heading">
        <div className="welcome-steps" aria-label={'第 ' + (step + 1) + ' 步，共 3 步'}>{step + 1} / 3</div>
        <h1 id="welcome-heading" ref={heading} tabIndex={-1}>{headings[step]}</h1>
        <p>{intros[step]}</p>
        {step === 0 && <fieldset className="welcome-choices" aria-label="常用场景">
          {choices.map(({ title, icon: Icon, home, routine }, index) => <label key={title}>
            <Icon size={21} /><span>{title}</span>
            <input type="radio" name="intent" checked={intent === index} onChange={() => {
              setIntent(index); setProfile({ ...profile, home, routine });
            }} />
          </label>)}
        </fieldset>}
        {step === 1 && <fieldset className="resident-settings welcome-options" aria-label="使用偏好">
          <Preferences value={profile} onChange={setProfile} />
          <label>常驻桌面胶囊<input type="checkbox" checked={floating ?? resident.floating} onChange={(event) => setFloating(event.target.checked)} /></label>
        </fieldset>}
        {step === 2 && <fieldset className="welcome-consent" disabled={busy} aria-label="使用说明和可选授权">
          <label><input type="checkbox" checked={profile.readGuide} onChange={(event) => setProfile({ ...profile, readGuide: event.target.checked })} />
            <span>我已了解本地使用说明<small>遮挡只隐藏画面，原文和备份仍为明文。Windows 听写需手动开启，由微软联网处理语音。</small></span>
          </label>
          <label><input type="checkbox" checked={cloud} onChange={(event) => setCloud(event.target.checked)} />
            <span>允许手动整理时使用 DeepSeek<small>仅当主动整理复杂文字时，mimo 才会把理解所需的文字发送给 DeepSeek，每天最多 5 次。图片和遮挡内容留在本机。可在设置中撤回云授权，已发送的内容无法收回。</small></span>
          </label>
        </fieldset>}
        {error && <p role="alert" className="error-text">{error}</p>}
        <footer>
          {step > 0 && <button type="button" className="button subtle" disabled={busy} onClick={() => { setError(''); setStep(step - 1); }}>上一步</button>}
          {step < 2 ? <button type="button" className="button primary" onClick={() => setStep(step + 1)}>继续 <ChevronRight size={16} /></button>
            : <button type="button" className="button primary" disabled={busy} onClick={() => void apply()}>{busy ? '正在保存…' : cloud ? '授权并开始' : '仅在本地使用'}</button>}
        </footer>
      </section>
      <aside className="welcome-preview" aria-label="首页预览" aria-live="polite">
        {step === 2 ? <><ShieldCheck size={36} /><strong>{cloud ? '手动整理时可用云端' : '仅本地'}</strong><p>保存备忘不会触发云端整理。</p></> :
          <>{profile.home === 'compose' ? <FilePenLine size={36} /> : <CalendarDays size={36} />}
            <strong>{profile.home === 'compose' ? '新建备忘' : dayLabel(localDay())}</strong>
            <p>{profile.home === 'compose' ? '打开首页就能写字、粘贴图片。' : '日程会先显示今天的安排。'}</p>
            <p>调整安排时默认{routines[profile.routine].name}</p>
            {step === 1 && <p>{questions[profile.questions]}{(floating ?? resident.floating) && ' · 显示桌面胶囊'}</p>}
          </>}
      </aside>
    </div>
  </main>;
}
