import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useRef, useState } from 'react';
import { collections, families, milestone, pins, weekProgress, type Activity, type Pin, type Win } from './activity';
import { Medal, UnlockMedal } from './Medal';
import { ScheduleDialog } from './ScheduleEditor';

type Props = {
  data: Activity;
  today: string;
  history: Map<string, Win[]>;
  pin: Pin | null;
  inspect: (pin: Pin | null) => void;
};

function AwardTime({ win }: { win: Win }) {
  return <time dateTime={win.minute ? win.day + 'T' + win.minute + '+08:00' : win.day}>
    {win.day.replaceAll('-', '.')}{win.minute && '  ' + win.minute}
  </time>;
}

function Receipt({ wins }: { wins: Win[] }) {
  const [show, expand] = useState(false);
  if (!wins.length) return <div className="pin-receipt">尚未获得</div>;
  if (wins.length === 1) return <div className="pin-receipt"><AwardTime win={wins[0]}/> 获得</div>;
  return <div className="pin-receipt">
    <button type="button" aria-expanded={show} onClick={() => expand(!show)}>
      已获得 {wins.length} 次 <span>最近 <AwardTime win={wins[0]}/></span><ChevronDown size={15}/>
    </button>
    {show && <ol aria-label="历次获得时间" tabIndex={0}>
      {wins.map((win, i) => <li key={win.monday ?? win.day}>第 {wins.length - i} 次 <AwardTime win={win}/></li>)}
    </ol>}
  </div>;
}

function PinBook({ pin, data, today, history, inspect }: Props & { pin: Pin }) {
  const name = families[pin.series];
  const pages = collections.find(c => c.name === name)!.pages;
  const index = pages.indexOf(pin);
  const wins = history.get(pin.code)!;
  const [preview, paint] = useState(false);
  const [replay, play] = useState(0);
  const earned = wins.length > 0;
  const reduced = document.documentElement.dataset.motion === 'reduced' ||
    window.matchMedia?.('(prefers-reduced-motion: reduce), (forced-colors: active)').matches;
  const action = earned ? (reduced ? '已获得' : '重播解锁动画') : preview ? '恢复黑白' : '预览彩色';
  const [direction, turn] = useState(0);
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const next = earned ? pages.find(p => p.series === pin.series && p.goal > pin.goal && !history.get(p.code)?.length) : pin;
  const gap = next && milestone(next, data.days, today);
  const progress = pin.series === 'weekly' && weekProgress(pin, today, data.days, wins);

  function flip(step: number) {
    turn(step);
    paint(false);
    play(0);
    inspect(pages[(index + step + pages.length) % pages.length]);
  }

  return <ScheduleDialog title={name + '系列'} busy={false} dismissOutside onClose={() => inspect(null)}>
    <div className="pin-inspect" data-direction={direction} onKeyDown={event => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        flip(event.key === 'ArrowLeft' ? -1 : 1);
      }
    }}>
      <div className="pin-stage">
        <button type="button" className="pin-turn" aria-label="上一枚" onClick={() => flip(-1)}><ChevronLeft size={21}/></button>
        <button type="button" className="pin-preview" data-initial-focus aria-label={action}
          aria-disabled={earned && reduced || undefined} aria-pressed={earned ? undefined : preview}
          onPointerDown={e => {
            if (e.button !== 0 || !e.isPrimary) return;
            swiped.current = false;
            pointer.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerCancel={() => { pointer.current = null; }}
          onPointerUp={e => {
            const start = pointer.current;
            if (!start || start.id !== e.pointerId) return;
            pointer.current = null;
            const dx = e.clientX - start.x;
            if (Math.abs(dx) >= 32 && Math.abs(dx) > Math.abs(e.clientY - start.y)) {
              swiped.current = true;
              flip(dx < 0 ? 1 : -1);
            }
          }}
          onClick={e => {
            if (!swiped.current || !e.detail) {
              if (!earned) paint(!preview);
              else if (!reduced) play(n => n + 1);
            }
            swiped.current = false;
          }}>
          <span className="pin-leaf" key={pin.code}>
            {earned && replay ? <UnlockMedal key={replay} pin={pin}/> : <Medal pin={pin} earned={earned}/>}
            {!earned && <Medal pin={pin} earned={false} preview/>}
          </span>
          <span>{earned && reduced ? action : '轻点' + action}</span>
        </button>
        <button type="button" className="pin-turn" aria-label="下一枚" onClick={() => flip(1)}><ChevronRight size={21}/></button>
      </div>
      <div className="pin-index" aria-hidden="true">
        {pages.map(p => <i key={p.code} data-here={p === pin || undefined}/>)}
      </div>
      <div className="pin-caption" aria-live="polite" aria-atomic="true">
        <span className="pin-position">第 {index + 1} 枚，共 {pages.length} 枚</span>
        <h3>{pin.name}</h3>
        <p>{pin.rule}</p>
        {gap && gap.left > 0 && <p className="milestone">{earned ? '下一枚「' + next!.name + '」' : ''}{pin.series === 'daily' ? '今天' : ''}还差 {gap.left} {gap.unit}</p>}
        {progress && <div className="pin-week">
          <span>{progress.achieved ? '本周已获得' : '本周 ' + progress.tally + ' / ' + pin.goal + ' 天'}</span>
          <span className="pin-track" aria-hidden="true">{Array.from({length: pin.goal}, (_, i) =>
            <i key={i} data-met={i < progress.tally || undefined}/>)}</span>
          每周可重复
        </div>}
      </div>
      <Receipt key={pin.code} wins={wins}/>
    </div>
  </ScheduleDialog>;
}

export function PinCollection(props: Props) {
  const { history, pin, inspect } = props;
  const earned = pins.filter(p => history.get(p.code)?.length).length;
  return <section className="pin-collection" aria-labelledby="pins-heading">
    <div className="pins-heading"><h2 id="pins-heading">勋章收藏 <span>Pins</span></h2>
      <span>已获得 {earned} / {pins.length} 种</span></div>
    <div className="pin-shelf">
      {collections.map(({ name, pages }) => {
        const won = pages.filter(p => history.get(p.code)?.length);
        const cover = won.reduce((best, p) => {
          const latest = history.get(p.code)![0];
          const prior = history.get(best.code)![0];
          return !prior || latest.day + (latest.minute ?? '') >= prior.day + (prior.minute ?? '') ? p : best;
        }, pages[0]);
        return <button type="button" key={name} aria-haspopup="dialog" aria-label={name + '系列，已获得 ' + won.length + ' 种，共 ' + pages.length + ' 种'}
          onClick={() => inspect(cover)}>
          <Medal pin={cover} earned={!!won.length}/>
          <strong>{name}</strong>
          <small>{won.length} / {pages.length}</small>
        </button>;
      })}
    </div>
    {pin && <PinBook {...props} pin={pin}/>}
  </section>;
}
