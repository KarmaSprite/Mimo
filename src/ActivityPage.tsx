import { recap, duration as focusTime } from './activity';
import { ChevronLeft, ChevronRight, Info } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { dayLabel } from './dates';
import { ScheduleDialog } from './ScheduleEditor';
import { count, emptyDay, metrics, periodView, pinHistory, pins, type Activity, type Metric, type Period, type Pin } from './activity';
import { Medal } from './Medal';
import { PinCollection } from './PinCollection';
import './activity.css';

function Trends({ data, history, today, inspect }: { data: Activity; history: ReturnType<typeof pinHistory>; today: string; inspect: (pin: Pin) => void }) {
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
  const awards = chosen ? pins.filter(p => history.get(p.code)?.some(w => w.day === chosen.key)) : [];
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

export default function ActivityPage({ data, today, initialPin, onInspect }: {
  data: Activity; today: string; initialPin?: string; onInspect: () => void;
}) {
  const history = useMemo(() => pinHistory(data), [data]);
  const [pin, inspect] = useState<Pin | null>(null);
  const [info, explain] = useState(false);
  useEffect(() => {
    if (!initialPin) return;
    if (history.get(initialPin)?.length) inspect(pins.find(p => p.code === initialPin) ?? null);
    onInspect();
  }, [initialPin, history, onInspect]);
  const [lastWeek, setLastWeek] = useState(false);
  const week = recap(data.days, today, lastWeek ? -1 : 0);
  const awards = Object.values(data.pins).filter(d => d >= week.start && d <= week.end && d <= today).length;
  const current = data.days.find(d => d.day === today) ?? emptyDay;
  const total = data.days.reduce((sum, d) => sum + d.completed, 0);
  const recent = pins.flatMap(pin => {
    const win = history.get(pin.code)?.find(win => win.day <= today);
    return win ? [{ pin, win, when: win.day + (win.minute ?? '') }] : [];
  }).sort((a, b) => b.when.localeCompare(a.when))[0];
  const featured = recent?.pin ?? pins[0];
  return <div className="activity-inner">
    <header><h1 id="activity-heading">统计</h1>
      <button type="button" className="icon-button" aria-label="统计说明" title="统计说明" onClick={() => explain(true)}><Info size={17}/></button>
    </header>
    <div className="activity-overview">
      <div className="activity-totals">
        <h2>累计完成</h2>
        <div><strong>{total.toLocaleString('zh-CN')}</strong> 项</div>
        <h3>今天</h3>
        <dl>{(Object.keys(metrics) as Metric[]).map(m => <div key={m} data-metric={m}>
          <dt>{metrics[m]}</dt><dd>{count(current[m], m)}</dd>
        </div>)}</dl>
      </div>
      <Trends history={history} data={data} today={today} inspect={inspect} />
    </div>
    <button type="button" className="recent-pin" aria-haspopup="dialog" onClick={() => inspect(featured)}>
      <Medal pin={featured} earned={!!recent} />
      <span><small>{recent ? '最近获得' : '第一枚勋章'}</small>
        <b>{featured.name}</b></span>
      <span>{recent ? [recent.win.day, recent.win.minute].filter(Boolean).join(' ') : featured.rule}</span>
      <ChevronRight size={16} aria-hidden="true" />
    </button>
    <details className="week-recap">
      <summary>每周回顾</summary>
      <button type="button" className="button subtle" onClick={() => setLastWeek(v => !v)}>{lastWeek ? '返回本周' : '查看上周'}</button>
      <h2>{lastWeek ? '上周' : '本周'}回顾 <small>{week.start.slice(5).replace('-', '.')} – {week.end.slice(5).replace('-', '.')}</small></h2>
      <p>{week.days ? week.days + ' 天有足迹　完成 ' + week.completed + ' 项　记录 ' + week.recorded + ' 条　专注 ' + focusTime(week.focusMs) : '这周还没有活动记录'}{awards > 0 && '　获得 ' + awards + ' 枚勋章'}</p>
    </details>
    <PinCollection history={history} today={today} data={data} pin={pin} inspect={inspect} />
    {info && <ScheduleDialog title="统计说明" busy={false} dismissOutside onClose={() => explain(false)}>
      <div className="activity-info">
        <p>完成只计算新版里勾选的待办。普通归档和旧版归档不计。恢复为待办会扣回，已获得的勋章仍保留。</p>
        <p>记录按新建日期统计，编辑不重复计算。彻底删除后会移除该记录，已经完成的次数匿名保留。</p>
        <p>专注按结束当天的实际用时计入，暂停时间不计。所有日期按北京时间划分。</p>
        <p>每周勋章按周一至周日计算，每种每周可获得一次。同一天只算一天，天数无需连续。</p>
        <p>统计只在本机处理，页面只接收每日合计和获章时间。历史记录只有日期时，按日期显示。</p>
      </div>
    </ScheduleDialog>}
  </div>;
}
