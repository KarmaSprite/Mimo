import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { ChevronLeft, ChevronRight, Info } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { dayLabel, localDay, shiftDay, stamp } from './dates';
import { ScheduleDialog } from './ScheduleEditor';
import { count, emptyDay, families, metrics, periodView, pins, type Activity, type Metric, type Period, type Pin } from './activity';
import { Medal } from './Medal';
import './activity.css';

function Trends({ data, today, inspect }: { data: Activity; today: string; inspect: (pin: Pin) => void }) {
  const { days } = data;
  const [picked, pick] = useState('');
  const [period, periodTo] = useState<Period>('周');
  const [metric, metricTo] = useState<Metric>('completed');
  const [offset, move] = useState(0);
  const [selected, select] = useState('');
  const { label, bars, sum, start } = useMemo(
    () => periodView(today, period, offset, days, metric), [today, period, offset, days, metric]);
  const chosen = bars.find(b => b.key === picked);
  const active = bars.find(b => b.key === selected) ?? chosen;
  const recap = chosen && days.find(d => d.day === chosen.key);
  const awards = chosen ? pins.filter(p => data.pins[p.code] === chosen.key) : [];
  function changePeriod(p: Period, position = 0) {
    periodTo(p);
    move(position);
    select('');
    pick('');
  }
  function toggle(key: string) {
    if (period === '年') {
      const [y, m] = key.split('-').map(Number);
      const [thisYear, thisMonth] = today.split('-').map(Number);
      changePeriod('月', (y - thisYear) * 12 + m - thisMonth);
      return;
    }
    pick(current => current === key ? '' : key);
  }
  const max = Math.max(1, ...bars.map(b => b.value));
  const first = days[0]?.day ?? today;
  return <section className="trends" aria-label="趋势" data-metric={metric}>
    <div className="trend-head">
      <div className="metric-tabs" role="group" aria-label="趋势指标">
        {(Object.keys(metrics) as Metric[]).map(m => <button type="button" key={m} aria-pressed={m === metric}
          onClick={() => metricTo(m)}>{metrics[m]}</button>)}
      </div>
      <div className="mimo-segments" role="group" aria-label="趋势范围">
        {(['周', '月', '年'] as const).map(p => <button key={p} type="button" aria-pressed={period === p}
          onClick={() => changePeriod(p)}>{p}</button>)}
      </div>
    </div>
    <div className="trend-readout">
      <span aria-live="polite">{active ? active.date : label} <b>{count(active?.value ?? sum, metric)}</b></span>
      <div>
        {offset < 0 && <button type="button" onClick={() => changePeriod(period)}>本{period}</button>}
        <button type="button" className="icon-button" aria-label={'上一' + period} disabled={first >= start}
          onClick={() => changePeriod(period, offset - 1)}><ChevronLeft size={16}/></button>
        <button type="button" className="icon-button" aria-label={'下一' + period} disabled={!offset}
          onClick={() => changePeriod(period, offset + 1)}><ChevronRight size={16}/></button>
      </div>
    </div>
    <div className="bar-plot" key={period + metric + start} role="group" aria-label={label + ' ' + metrics[metric]}
      onPointerLeave={() => select('')} onBlur={() => select('')}
      onKeyDown={e => {
        if (e.key === 'Escape') { pick(''); select(''); return; }
        if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
        const entries = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
        const current = entries.indexOf(e.target as HTMLButtonElement);
        const target = e.key === 'Home' ? 0 : e.key === 'End' ? entries.length - 1 :
          current + (e.key === 'ArrowRight' ? 1 : -1);
        e.preventDefault();
        entries[target]?.focus();
      }}>
      {bars.map(b => <button type="button" key={b.key} disabled={b.future}
        aria-label={b.date + ' ' + (b.future ? '尚未到来' : count(b.value, metric))}
        onPointerEnter={() => select(b.future ? '' : b.key)} onFocus={() => select(b.key)}
        aria-pressed={period === '年' ? undefined : b === chosen}
        title={b.future ? undefined : period === '年' ? '查看' + b.date : b === chosen ? '收起当天回顾' : '查看当天回顾'}
        onClick={() => toggle(b.key)} data-current={b.current || undefined} data-picked={b === active || undefined}>
        <span><i style={{ height: b.value ? 100 * b.value / max + '%' : 0, minHeight: b.value ? '2px' : 0 }} /></span>
        <small>{b.name}</small>
      </button>)}
      {!sum && <span className="quiet-period">这段时间还没有{metric === 'completed' ? '勾选的待办' : metric === 'focusMs' ? '结束的专注' : '新记录'}</span>}
    </div>
    {chosen && <div className="day-recap" key={chosen.key} role="region" aria-label="当天回顾">
      <div className="recap-head"><strong>{dayLabel(chosen.key)}</strong>
        <button type="button" onClick={() => { pick(''); select(''); }}>收起</button>
      </div>
      <dl>{(Object.keys(metrics) as Metric[]).map(m => <div key={m} data-metric={m}>
        <dt>{metrics[m]}</dt><dd>{count(recap?.[m] ?? 0, m)}</dd>
      </div>)}</dl>
      {!!awards.length && <div className="recap-pins">{awards.map(p =>
        <button key={p.code} type="button" aria-haspopup="dialog" onClick={() => inspect(p)}>
          <Medal pin={p} earned />{p.name}
        </button>)}</div>}
    </div>}
  </section>;
}

function PinCollection({ data, pin, inspect }: { data: Activity; pin: Pin | null; inspect: (pin: Pin | null) => void }) {
  const [filter, choose] = useState('全部');
  const earned = pins.filter(p => data.pins[p.code]).sort((a, b) => data.pins[b.code].localeCompare(data.pins[a.code]));
  const remaining = pins.filter(p => !data.pins[p.code]);
  const previews = [...new Set(remaining.map(p => p.series))].map(s => remaining.find(p => p.series === s)!);
  const ordered = [...earned, ...previews, ...remaining.filter(p => !previews.includes(p))];
  const filters = ['全部', '已获得', ...new Set(Object.values(families))];
  const shown = filter === '全部' ? ordered : filter === '已获得' ? earned : pins.filter(p => families[p.series] === filter);
  const next = pin && pins.find(p => p.series === pin.series && p.tier === pin.tier + 1);
  const date = pin && data.pins[pin.code];
  return <section className="pin-collection" aria-labelledby="pins-heading">
    <div className="pins-heading"><h2 id="pins-heading">勋章收藏 <span>Pins</span></h2><span>已获得 {earned.length} / {pins.length}</span></div>
    <div className="pin-filter" role="group" aria-label="筛选勋章">{filters.map(f =>
      <button type="button" key={f} aria-pressed={f === filter} onClick={() => choose(f)}>{f}</button>)}</div>
    <div className="pin-shelf">
      {shown.map(p => <button type="button" key={p.code} aria-haspopup="dialog"
        aria-label={p.name + (data.pins[p.code] ? '，已获得' : '，未获得')} onClick={() => inspect(p)}>
        <Medal pin={p} earned={!!data.pins[p.code]} />
        <strong>{p.name}</strong>
        <small>{data.pins[p.code]?.replaceAll('-', '.') ?? (p.series === 'focus' ? p.goal + ' 小时' :
          p.series === 'daily' ? '单日 ' + p.goal + ' 项' : p.series === 'done' ? p.goal + ' 项' :
            p.series === 'record' ? p.goal + ' 条' : '时光')}</small>
      </button>)}
    </div>
    {!shown.length && <p className="no-pins">勾选第一项待办，就能在这里见到「第一步」。</p>}
    {pin && <ScheduleDialog title={pin.name} busy={false} dismissOutside onClose={() => inspect(null)}>
      <div className="pin-inspect">
        <Medal pin={pin} earned={!!date} />
        <span>{families[pin.series]}系列{pin.code.includes('-') ? ' · 第 ' + (pin.tier + 1) + ' 级' : ''} · {date ? date.replaceAll('-', '.') + ' 获得' : '尚未获得'}</span>
        <strong>{pin.rule}</strong>
        {next && <button type="button" onClick={() => inspect(next)}>下一枚 · {next.name} <ChevronRight size={15}/></button>}
      </div>
    </ScheduleDialog>}
  </section>;
}

export default function ActivityPage({ revision, initialPin, onInspect }: {
  revision: number; initialPin?: string; onInspect?: () => void;
}) {
  const [pin, inspect] = useState<Pin | null>(null);
  const [data, setData] = useState<Activity>();
  const [failed, fail] = useState(false);
  const [retry, refresh] = useState(0);
  const [info, explain] = useState(false);
  const [today, setDay] = useState(() => localDay());
  useEffect(() => {
    if (!initialPin || !data) return;
    if (data.pins[initialPin]) inspect(pins.find(p => p.code === initialPin) ?? null);
    onInspect?.();
  }, [initialPin, data, onInspect]);
  useEffect(() => {
    let generation = 0;
    let disposed = false;
    let timer: number;
    function read() {
      if (disposed || document.hidden) return;
      const now = localDay();
      setDay(now);
      window.clearTimeout(timer);
      timer = window.setTimeout(read, Math.max(100, stamp(shiftDay(now, 1), '00:00') - Date.now()));
      const token = ++generation;
      void invoke<Activity>('activity_summary').then(value => {
        if (token !== generation || disposed) return;
        setData(value);
        fail(false);
      }, () => { if (!disposed && token === generation) fail(true); });
    }
    read();
    const sub = isTauri() ? listen('clock-changed', read) : undefined;
    void sub?.catch(() => undefined);
    window.addEventListener('focus', read);
    window.addEventListener('pageshow', read);
    document.addEventListener('visibilitychange', read);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      void sub?.then(stop => stop()).catch(() => undefined);
      window.removeEventListener('focus', read);
      window.removeEventListener('pageshow', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, [revision, retry]);
  const current = data?.days.find(d => d.day === today) ?? emptyDay;
  const total = data?.days.reduce((sum, d) => sum + d.completed, 0) ?? 0;
  return <section className="activity-page" aria-labelledby="activity-heading">
    <div className="activity-inner">
      <header><h1 id="activity-heading">统计</h1>
        <button type="button" className="icon-button" aria-label="统计说明" title="统计说明" onClick={() => explain(true)}><Info size={17}/></button>
      </header>
      {failed ? <div role="alert">暂时无法读取统计。<button className="button" type="button" onClick={() => refresh(retry + 1)}>重试</button></div>
        : !data ? <p role="status">正在读取统计…</p> : <>
        <div className="activity-overview">
          <div className="activity-totals">
            <h2>累计完成</h2>
            <div><strong>{total.toLocaleString('zh-CN')}</strong> 项</div>
            <h3>今天</h3>
            <dl>{(Object.keys(metrics) as Metric[]).map(m => <div key={m} data-metric={m}>
              <dt>{metrics[m]}</dt><dd>{count(current[m], m)}</dd>
            </div>)}</dl>
          </div>
          <Trends data={data} today={today} inspect={inspect} />
        </div>
        <PinCollection data={data} pin={pin} inspect={inspect} />
      </>}
      {info && <ScheduleDialog title="统计说明" busy={false} dismissOutside onClose={() => explain(false)}>
        <div className="activity-info">
          <p>完成只计算新版里勾选的待办。普通归档和旧版归档不计。恢复为待办会扣回，已获得的勋章仍保留。</p>
          <p>记录按新建日期统计，编辑不重复计算。彻底删除后会移除该记录，已经完成的次数匿名保留。</p>
          <p>专注按结束当天的实际用时计入，暂停时间不计。所有日期按北京时间划分。</p>
          <p>统计只在本机处理，页面只接收每日合计和获章日期。</p>
        </div>
      </ScheduleDialog>}
    </div>
  </section>;
}
