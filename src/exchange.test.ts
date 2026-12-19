// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { parseBundle, serializeBundle, prepareBundle, type Catalog } from './exchange';
import demo from './judges.mimo.json?raw';
import { parseShift, moveRows, repeatRows } from './shifts';
import { label } from './exchange';
import { pins, milestone, recap } from './activity';
import { dayGaps } from './WeekView';
import type { ScheduleItem } from './schedule';
import { stamp } from './dates';
import { restorePrefs, savedPrefs } from './portable';

describe('Mimo 日程交换', () => {
  const sample = parseBundle(demo,'2026-12-31');
  const catalog: Catalog = {version:3,events: sample.events,notes:sample.notes.map(([kind,text],i) => [String(i),kind,text])};
  it('评委示例跨年，重复导入不追加，空库可预览', () => {
    expect(sample.events).toHaveLength(11);
    expect(sample.notes).toHaveLength(4);
    expect(label(sample.events[4])).toContain('01-01');
    expect(prepareBundle(catalog,sample)).toMatchObject({skipped:15,events:[],notes:[]});
    expect(prepareBundle({version:0,events:[],notes:[]},sample).events).toHaveLength(11);
  });
  it('默认排除备忘和遮挡内容，选择附带正文可往返', () => {
    const hidden = {...sample.events[0],masked:true,title:'隐私'};
    const text = serializeBundle({...catalog,events:[...sample.events,hidden]},false);
    expect(text).not.toContain('隐私');
    expect(text).not.toContain('洗衣液');
    expect(parseBundle(serializeBundle(catalog,true))).toEqual(sample);
  });
  it('拒绝非法日期、版本、内部标识和未完成的文件', () => {
    const obj = JSON.parse(demo);
    expect(() => parseBundle('{')).toThrow();
    expect(() => parseBundle(JSON.stringify({...obj, version:2}))).toThrow();
    for (const row of [{id:'old'}, {start:'25:03'}, {day:'2026-02-29',offset:undefined}, {end:'01:00'}, {reminderMin:-1}]) {
      expect(() => parseBundle(JSON.stringify({...obj,events:[{...obj.events[0],...row}]}))).toThrow();
    }
  });
  it('相接不冲突，相交时显示已有安排，重复文件内去重', () => {
    const first = sample.events[0];
    const second = {...sample.events[1],startMs:first.endMs!};
    expect(prepareBundle({...catalog,events:[first]}, {events:[second],notes:[]}).conflicts).toHaveLength(0);
    const overlap = {...second,startMs:second.startMs-60000};
    const result = prepareBundle({...catalog,events:[first]}, {events:[overlap,overlap],notes:[]});
    expect(result.skipped).toBe(1);
    expect(result.conflicts[0]).toContain('高等数学');
  });
  it('只恢复白名单偏好，保留设备授权状态', () => {
    localStorage.setItem('mimo.agenda.v1','[{"id":"a"}]');
    const payload = JSON.parse(savedPrefs());
    localStorage.clear();
    restorePrefs(JSON.stringify({...payload,permission:'granted'}));
    expect(localStorage.getItem('permission')).toBeNull();
    expect(localStorage.getItem('mimo.agenda.v1')).toContain('a');
    expect(() => restorePrefs('{}')).toThrow();
  });
});
describe('排班与回顾', () => {
  it('每周六 18–22 点，改到周日时默认只移一次，整组可选', () => {
    const weekly=parseShift('以后每周六晚上六点到十点上班。','2026-12-14');
    expect(weekly).toMatchObject({kind:'repeat',start:'18:00',end:'22:00',title:'上班',day:'2026-12-19'});
    const change=parseShift('这周六不用上班了，改到周日。','2026-12-14');
    expect(change).toMatchObject({kind:'move',day:'2026-12-19',to:'2026-12-20',title:'上班'});
    if (weekly?.kind !== 'repeat' || change?.kind !== 'move') throw Error();
    const rows=repeatRows(weekly,4,20).map((r,i) => ({...r,id:'e'+i}));
    const one=moveRows(change,rows[0],rows,false);
    expect(one).toHaveLength(1);
    expect(label(one[0])).toContain('12-20 18:00–22:00');
    expect(moveRows(change,rows[0],rows,true)).toHaveLength(4);
    expect(moveRows({...change,to:null},rows[0],rows,false)[0].cancel).toBe(true);
  });
  it('同日改时保留原时长，跨夜后日期正确，次日另一项能提示冲突', () => {
    const day = '2026-12-19';
    const move = parseShift('周六上班改到晚上十一点', '2026-12-14');
    expect(move).toMatchObject({ kind:'move', day, to:day, start:'23:00', title:'上班' });
    if (move?.kind !== 'move') throw Error();
    const original = {title:'上班', id:'one', startMs:stamp(day,'18:00'), endMs:stamp(day,'22:00'), place:null, reminderMin:10};
    const next = {...original, id:'two', title:'值班', startMs:stamp('2026-12-20','02:30'), endMs: stamp('2026-12-20','04:00')};
    const updated = moveRows(move, original, [original, next], false);
    expect(updated[0]).toMatchObject({endMs: stamp('2026-12-20','03:00'), reminderMin:10});
    expect(prepareBundle({version:1, events:[original,next], notes:[]}, {events: updated,notes:[]}).conflicts).toHaveLength(1);
  });
  it('相对改期要等待匹配原安排，否定和假设不能触发', () => {
    const ref = '2026-12-14';
    expect(parseShift('周六上班推迟半小时', ref)).toMatchObject({
      kind:'move', title:'上班', day:'2026-12-19', to:'2026-12-19', question:'推迟半小时',
    });
    expect(parseShift('周六上班改成明晚七点半', ref)).toMatchObject({to:'2026-12-15',start:'19:30'});
    for (const raw of ['周六上班别推迟半小时','周六上班不提前一刻钟','周六上班推迟半小时吗？','周六如果上班推迟半小时','周六上班持续25小时'])
      expect(parseShift(raw,ref),raw).toBeNull();
  });

  it('改到六点需要先补充，改期不误作取消，不擅自更改被遮挡的后续安排', () => {
    const ref = '2026-12-14';
    const ambiguous = parseShift('这周六上班改到周日六点', ref);
    expect(ambiguous).toMatchObject({question:'六点',to:'2026-12-20'});
    if (ambiguous?.kind !== 'move') throw Error();
    const current = {title:'上班',id:'m',series:'g',startMs:stamp(ref,'18:00'),endMs:null,place:null,reminderMin:null};
    expect(() => moveRows(ambiguous,current,[current],false)).toThrow('确认');
    expect(() => moveRows({...ambiguous,question:undefined},current,[current,{...current,id:'hidden',masked:true}],true)).toThrow('不可修改');
    for (const input of ['周六不用取消上班', '周六上班不用改到周日', '周六不用上班了，改到', '周六上班改到周日或周一', '周六上班改到2月30号', '周六上班改到周日又改到周一']) {
      expect(parseShift(input,ref),input).toBeNull();
    }
    expect(parseShift('下周六上班挪到周日',ref)).toMatchObject({day:'2026-12-26',to:'2026-12-27'});
  });
  it('跨夜标次日，疑问和未明确的时间不匹配', () => {
    const night=parseShift('每周三22:00到次日02:00值班','2026-12-14');
    expect(night?.kind).toBe('repeat');
    if (night?.kind === 'repeat') expect(label(repeatRows(night,2,null)[0])).toContain('次日 02:00');
    expect(parseShift('这周六不用上班了？','2026-12-14')).toBeNull();
    expect(parseShift('每周六可能上班','2026-12-14')).toBeNull();
  });
  it('重叠与跨日占用只扣一次，忽略短空档', () => {
    const day='2026-12-14';
    const rows=[['07:00','09:00'],['08:00','10:00'],['10:15','12:00'],['15:00','23:00']]
      .map(([a,b])=>({startMs:stamp(day,a),endMs:stamp(day,b)} as ScheduleItem));
    expect(dayGaps(day,rows)).toEqual(['12:00–15:00']);
  });
  it('跨年周回顾不取未来值，按实际完成与专注计算差额', () => {
    const days=['2026-12-31','2027-01-01','2027-01-02'].map(day=>({day,completed:3,recorded:1,focusMs:16*60000}));
    expect(recap(days,'2027-01-01',0)).toMatchObject({completed:6,recorded:2,days:2});
    expect(milestone(pins.find(p=>p.code==='focus-1')!,days,'2027-01-01')?.left).toBe(28);
    expect(milestone(pins.find(p=>p.code==='done-10')!,days,'2027-01-01')?.left).toBe(4);
  });
});
