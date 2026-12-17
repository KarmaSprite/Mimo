import { PinPreference } from './PinNotice';
import { useState, useSyncExternalStore } from 'react';
import { localDay, localTime, stamp } from './dates';

const key = 'mimo.greeting.v1';
const signal = 'mimo:greeting-change';
const defaults = { show: true, named: true, name: '', style: '自然' };
const styles = ['自然', '简洁', '温暖'];
type Prefs = typeof defaults;

function get() {
  try { return localStorage.getItem(key); } catch { return null; }
}
function subscribe(refresh: () => void) {
  window.addEventListener(signal, refresh);
  window.addEventListener('storage', refresh);
  return () => {
    window.removeEventListener(signal, refresh);
    window.removeEventListener('storage', refresh);
  };
}
function usePrefs(): Prefs {
  const raw = useSyncExternalStore(subscribe, get);
  try {
    const item = JSON.parse(raw ?? '{}');
    return {
      show: item.show !== false, named: item.named !== false,
      name: typeof item.name === 'string' ? cleanName(item.name) : '',
      style: styles.includes(item.style) ? item.style : '自然',
    };
  } catch { return defaults; }
}

function cleanName(value: string) {
  return Array.from(value.replace(/\s+/g, ' ').trim().replace(/[，,。！!？?、]+$/u, '').trim()).slice(0, 16).join('');
}

export function greeting(time: number, prefs: Prefs) {
  if (!prefs.show) return '';
  const day = localDay(time);
  const [hour, minute] = localTime(time).split(':').map(Number);
  const t = hour * 60 + minute;
  const slot = [60, 300, 480, 690, 810, 1050, 1140, 1380].filter(start => start <= t).length;
  const base = ['夜深了', '新的一天开始了', '早安', '上午好', '午安', '下午好', '傍晚好', '晚上好', '夜深了'][slot];
  const nickname = prefs.named ? cleanName(prefs.name) : '';
  if (prefs.style === '简洁') return base + (nickname ? '，' + nickname : '') + '。';
  const [, month, date] = day.split('-').map(Number);
  const weekday = new Date(day).getUTCDay();
  const daytime = slot >= 2 && slot < 8;
  const welcome = daytime && month === 1 && date === 1 ? '新年快乐'
    : daytime && date === 1 && slot === 3 ? month + '月，你好'
    : daytime && (slot === 3 || slot === 5) && (date + slot) % 3 === 0
      ? '周' + '日一二三四五六'[weekday] + '愉快' : base;
  if (prefs.style === '温暖' && welcome === base) {
    const extra = ['愿你有个好梦', '', '愿今天顺利', '慢慢来', '给自己留点时间', '愿今天顺利', '愿你有个好晚上', '把时间留给喜欢的事', '愿你有个好梦'][slot];
    if (extra) return welcome + (nickname ? '，' + nickname : '') + '。' + extra + '。';
  }
  if (nickname) return welcome + '，' + nickname + '。';
  if (welcome === '夜深了') return '夜深了，晚安。';
  return welcome === '早安' ? '早安，新的一天。' : welcome + '。';
}

export function Greeting({ now }: { now: number }) {
  const line = greeting(now, usePrefs());
  return line ? <div className="time-greeting" title={line}>{line}</div> : null;
}

export function GreetingSettings() {
  const prefs = usePrefs();
  const [preview, refresh] = useState(Date.now);
  const [example, choose] = useState('');
  const [draft, write] = useState(prefs.name);
  const [error, warn] = useState(false);
  function update(fields: Partial<Prefs>) {
    try {
      localStorage.setItem(key, JSON.stringify({ ...prefs, ...fields }));
      window.dispatchEvent(new Event(signal));
      refresh(Date.now());
      warn(false);
    } catch { warn(true); }
  }
  return <fieldset className="resident-settings greeting-prefs">
    <legend>个性化</legend>
    <label>显示时光问候<input type="checkbox" checked={prefs.show} onChange={e => update({ show: e.target.checked })} /></label>
    {prefs.show && <>
      <label>你的称呼<input type="text" placeholder="选填昵称" value={draft} maxLength={16}
        onBlur={() => write(cleanName(draft))}
        onChange={e => { write(e.target.value); update({ name: cleanName(e.target.value) }); }} /></label>
      <label>在问候中使用昵称<input type="checkbox" checked={prefs.named} onChange={e => update({ named: e.target.checked })} /></label>
      <div className="greeting-row">问候风格<div className="mimo-segments" role="group" aria-label="问候风格">
        {styles.map(style => <button key={style} type="button" aria-pressed={prefs.style === style}
          onClick={() => update({ style })}>{style}</button>)}
      </div></div>
      <div className="greeting-row">预览<div role="group" aria-label="预览时段">
        {[['', '现在'], ['06:30', '清晨'], ['20:00', '晚上'], ['23:45', '深夜']].map(([time, label]) =>
          <button key={time} type="button" aria-pressed={example === time}
            onClick={() => { choose(time); refresh(Date.now()); }}>{label}</button>)}
      </div></div>
      <p aria-live="polite">{greeting(example ? stamp(localDay(preview), example) : preview, prefs)}</p>
    </>}
    <PinPreference />
    {error && <p role="alert">未能保存问候设置，请检查本地存储。</p>}
  </fieldset>;
}
