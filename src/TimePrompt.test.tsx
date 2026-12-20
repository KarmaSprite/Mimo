// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectAgenda, requestMemoTime } from './agenda';
import type { Memo } from './memos';
import { stamp } from './ScheduleEditor';
import type { ScheduleDraft, ScheduleItem } from './schedule';
import { memoIntent, parseTimeReply, timeAnswer } from './timeIntent';
import { useTimePrompt } from './TimePrompt';
import { defaultProfile, saveProfile } from './welcomeProfile';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => false }));

const reference = '2026-12-15';
const day = '2026-12-19';
const now = stamp(reference, '13:00');
const memo: Memo = {
  id: 'm1', rev: 3, reference, updatedMs: now, title: '', plain: '周六晚上上班',
  masked: false, archived: false, deletedMs: null, pinned: false, attachments: [], body: null,
};
const item = { id: 'memo:m1', sourceId: memo.id, title: memo.plain, kind: 'unassigned', bucket: 'note' } as ScheduleItem;

describe('本地识别', () => {
  it('保存后的自动标签保留有空再做和长期准备，手动改为资料时以用户为准', () => {
    for (const [plain, bucket] of [['有空学 Rust', 'later'], ['准备期末考试', 'goal']] as const) {
      const input = { ...item, title: plain, bucket };
      const record = { id: memo.id, intent: memoIntent({ ...memo, plain }), manual: false };
      const automatic = projectAgenda([input], reference, now, JSON.stringify([record]));
      expect(automatic.tasks.map((entry) => entry.bucket)).toEqual([bucket]);
      expect(automatic.notes).toHaveLength(0);
      const manual = projectAgenda([input], reference, now, JSON.stringify([{ id: memo.id, intent: { kind: 'note' }, manual: true }]));
      expect(manual.notes[0]?.title).toBe(plain);
      expect(manual.tasks).toHaveLength(0);
    }
    expect(memoIntent({ ...memo, plain: '周五交报告' })).toMatchObject({ kind: 'task', day: '2026-12-18' });
    expect(memoIntent({ ...memo, plain: '宿舍门口快递柜在维修' })).toEqual({ kind: 'note' });
  });

  it('区分待办、随手记和固定义务，日期基于原始参考日', () => {
    expect(memoIntent(memo)).toEqual({ kind: 'work', day, title: '上班', period: '晚上', range: null });
    expect(memoIntent({ ...memo, plain: '买洗衣液' })).toEqual({ kind: 'task', day: null, dueMs: null });
    expect(memoIntent({ ...memo, plain: '拿快递' })).toEqual({ kind: 'task', day: null, dueMs: null });
    expect(memoIntent({ ...memo, plain: '拿铁配方' })).toEqual({ kind: 'note' });
    expect(memoIntent({ ...memo, plain: '周六买洗衣液' })).toEqual({ kind: 'task', day, dueMs: null });
    expect(memoIntent({ ...memo, plain: '星期六晚班' })).toEqual({ kind: 'work', day, title: '晚班', period: '晚上', range: null });
    expect(memoIntent({ ...memo, plain: '本周六17:00前交作业' })).toEqual({ kind: 'task', day, dueMs: stamp(day, '17:00') });
    expect(memoIntent({ ...memo, plain: '下周一上午九点开会' })).toMatchObject({
      kind: 'work', day: '2026-12-21', title: '开会', range: { start: '09:00', end: '' },
    });
    expect(memoIntent({ ...memo, plain: '明晚面试', reference: '2026-12-31' })).toMatchObject({
      kind: 'work', day: '2027-01-01', period: '晚上',
    });
    expect(memoIntent({ ...memo, plain: '2027-01-02 18:30～22:00 值班' })).toMatchObject({
      kind: 'work', day: '2027-01-02', range: { start: '18:30', end: '22:00' },
    });
  });

  it.each(['随手记灵感', '周六晚上不用上班', '周六取消开会', '周六上班吗？', '灵感：周六值班现场', '2月30日面试', '周六和周日上班'])(
    '保留原文且不追问 %s', (plain) => { expect(memoIntent({ ...memo, plain })).toEqual({ kind: 'note' }); },
  );

  it('宽泛的一周不擅自排期，日常待办、灵感和否定保持安静', () => {
    for (const plain of ['下周交实验报告', '有空去买洗衣液', '下周末买洗衣液']) {
      expect(memoIntent({ ...memo, plain })).toEqual({ kind: 'task', day: null, dueMs: null });
    }
    for (const plain of ['突然想到一个游戏创意', '刚刚想到周六上班时能玩的游戏', '周六不确定要不要开会']) {
      expect(memoIntent({ ...memo, plain })).toEqual({ kind: 'note' });
    }
  });

  it('接着调整起止、保留时长、跨天和跨年，拒绝越界或不确定的改口', () => {
    const draft = {day:'2026-12-31', period:'晚上', range:{start:'23:45', end:''}};
    expect(timeAnswer('到次日凌晨十二点', reference, draft).range).toEqual({ start:'23:45',end:'00:00',nextDay:true });
    const late = timeAnswer('持续一个半小时', reference, draft);
    expect(late.range).toEqual({start:'23:45',end:'01:15',nextDay:true});
    const next = timeAnswer('推迟半小时', reference, late);
    expect(next).toMatchObject({day:'2027-01-01',range:{start:'00:15',end:'01:45'}});
    expect(next.range?.nextDay).toBeUndefined();
    expect(timeAnswer('提前一刻钟', reference, next).range).toEqual({start:'00:00',end:'01:30'});
    expect(timeAnswer('往后挪两天', reference, late)).toMatchObject({day:'2027-01-02',range:late.range});
    expect(timeAnswer('改成明晚七点半', reference, draft)).toMatchObject({day:'2026-12-16',range:{start:'19:30'}});
    expect(timeAnswer('推迟半小时', reference, {...draft,day:'2099-12-31'}).range).toBeNull();
    for (const input of ['先别推迟半小时','推迟半小时左右','推迟半小时或一小时','提前0分钟','往后挪两个月','持续24小时','到两点','到次日25:00']) {
      expect(timeAnswer(input, reference, draft).range,input).toBeNull();
    }
    expect(memoIntent({...memo,plain:'周六晚上十点到次日凌晨两点值班'})).toMatchObject({
      title:'值班', day, range:{start:'22:00',end:'02:00',nextDay:true},
    });
  });

  it('改口时接受分隔逗号，十二月提及一月时仅推断未指明的年份', () => {
    const nextYear = { ...memo, reference: '2026-12-30', plain: '1月2号晚上上班' };
    expect(memoIntent(nextYear)).toMatchObject({ kind: 'work', day: '2027-01-02', period: '晚上' });
    expect(memoIntent({ ...nextYear, plain: '2026年1月2号晚上上班' })).toMatchObject({ day: '2026-01-02' });
    expect(memoIntent({ ...nextYear, plain: '12月28号晚上上班' })).toMatchObject({ day: '2026-12-28' });
    expect(parseTimeReply('晚上六点半，到十点')).toEqual({ start: '18:30', end: '22:00' });
    expect(parseTimeReply('晚上六点，九点')).toBeNull();
    expect(parseTimeReply('晚上六点到十点，十一点')).toBeNull();
  });

  it('只在时段明确时接受简短答复，不拼接两个无关钟点', () => {
    expect(parseTimeReply('6', '晚上')).toEqual({ start: '18:00', end: '' });
    expect(parseTimeReply('6 到 10', '晚上')).toEqual({ start: '18:00', end: '22:00' });
    expect(parseTimeReply('6点上班，10点下班', '晚上')).toEqual({ start: '18:00', end: '22:00' });
    expect(parseTimeReply('06:00', '晚上')).toEqual({ start: '06:00', end: '' });
    expect(memoIntent({ ...memo, plain: '周六晚上六点上班，十点下班' })).toMatchObject({
      kind: 'work', title: '上班', day, range: { start: '18:00', end: '22:00' },
    });
    expect(memoIntent({ ...memo, plain: '购买洗衣液' })).toEqual({ kind: 'task', day: null, dueMs: null });
    expect(memoIntent({ ...memo, plain: '周六晚上六点或八点上班' })).not.toMatchObject({ range: { start: '18:00' } });
    for (const invalid of ['6', '6到10', '6点上班，10点下班', '25', '18到17', '18，20']) {
      expect(parseTimeReply(invalid)).toBeNull();
    }
  });

  it('用原文时段补足中文钟点，并验证区间', () => {
    expect(parseTimeReply('六点到十点', '晚上')).toEqual({ start: '18:00', end: '22:00' });
    expect(parseTimeReply('晚上六点半到十点一刻')).toEqual({ start: '18:30', end: '22:15' });
    expect(parseTimeReply('下午两点十五分至四点')).toEqual({ start: '14:15', end: '16:00' });
    expect(parseTimeReply('１８：３０ – ２２：００')).toEqual({ start: '18:30', end: '22:00' });
    expect(parseTimeReply('上午九点', '晚上')).toEqual({ start: '09:00', end: '' });
    for (const invalid of ['25:00', '18:70', '晚上六点到', '十点到六点', '18:00到18:00', '明天晚上', '大约六点吧']) {
      expect(parseTimeReply(invalid, '晚上')).toBeNull();
    }
    expect(parseTimeReply('六点到十点')).toBeNull();
  });
});

describe('右侧补时间', () => {
  let root: Root;
  let container: HTMLElement;
  let controller: ReturnType<typeof useTimePrompt>;
  const changed = vi.fn();
  let conflicts: Partial<ScheduleItem>[];
  const meeting = { id: 'other', kind: 'fixed' as const, title: '讨论会', startMs: stamp(day, '19:00'), endMs: stamp(day, '20:00') };

  function Harness() {
    controller = useTimePrompt(changed);
    return controller.panel;
  }

  beforeEach(async () => {
    localStorage.clear();
    vi.resetAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    conflicts = [];
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === 'schedule_preview') {
        const { input } = args as { input: ScheduleDraft };
        return { token: 'token-1', after: { ...input, id: 'new', kind: 'fixed', day }, conflicts } as never;
      }
      if (command === 'schedule_confirm') return { undoId: 'undo-1', duplicate: false } as never;
      if (command === 'schedule_undo') return undefined as never;
      throw Error('Unexpected command ' + command);
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<Harness />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  async function save(source = memo, opens = true) {
    await act(async () => { expect(controller.saved(source)).toBe(opens); });
  }
  async function fill(value: string, label = '补充时间') {
    const field = container.querySelector<HTMLInputElement>('input[aria-label="' + label + '"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  function button(label: string) {
    return [...container.querySelectorAll('button')].find((node) => (node.ariaLabel || node.textContent) === label)!;
  }
  async function click(label: string) { await act(async () => button(label).click()); }

  it('选词时忽略隐式提交和 Esc，结束后只写一次', async () => {
    await save();
    const input = container.querySelector<HTMLInputElement>('input[aria-label="补充时间"]')!;
    const form = input.form!;
    const submit = () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await act(async () => { input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); });
    await fill('六点');
    await act(async () => {
      submit();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(input.isConnected).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
    await act(async () => {
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      submit();
      submit();
    });
    expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual(['schedule_preview', 'schedule_confirm']);
  });

  it('原文已有模糊钟点时直接显示两种读法，明确否定时不追问', async () => {
    await save({ ...memo, plain: '周六六点上班' });
    expect(button('06:00')).toBeTruthy();
    await click('18:00');
    await click('稍后补充');
    await save({ ...memo, plain: '周六六点不用上班了？' }, false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('先问上下午，再补结束时间，再单改日期，只在最后提交一次', async () => {
    await save({ ...memo, plain: '周六上班' });
    await fill('六点');
    expect(container.textContent).toContain('06:00');
    expect(container.textContent).toContain('18:00');
    expect(button('加入日程')).toBeUndefined();
    await click('18:00');
    await fill('到十点');
    expect(container.textContent).toContain('18:00–22:00');
    await click('再补充');
    await fill('改到周日');
    expect(container.textContent).toContain('周日');
    expect(container.textContent).toContain('18:00–22:00');
    expect(invoke).not.toHaveBeenCalled();
    await click('加入日程');
    expect(invoke).toHaveBeenCalledWith('schedule_preview', {input: expect.objectContaining({
      startMs: stamp('2026-12-20', '18:00'), endMs: stamp('2026-12-20', '22:00'),
    })});
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('跨夜补问必须显式确认，遇冲突先核对，之后能撤销', async () => {
    conflicts = [meeting];
    await save();
    await fill('晚上七点');
    await click('再补充');
    await fill('到次日凌晨两点');
    expect(container.textContent).toContain('19:00–次日 02:00');
    await click('再补充');
    await fill('再推迟半小时');
    expect(container.textContent).toContain('19:30–次日 02:30');
    expect(invoke).not.toHaveBeenCalled();
    await click('加入日程');
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenLastCalledWith('schedule_preview',{input:expect.objectContaining({
      startMs: stamp(day,'19:30'), endMs: stamp('2026-12-20','02:30'),
    })});
    await click('仍然加入');
    await click('撤销');
    expect(invoke).toHaveBeenLastCalledWith('schedule_undo',{undoId:'undo-1'});
  });

  it('只说日期和时段先接着问，否定、矛盾和不合法的时间不沿用旧答案', async () => {
    await save();
    await fill('改到明早');
    await click('继续');
    await fill('九点半');
    expect(container.textContent).toContain('09:30');
    await click('再补充');
    for (const invalid of ['取消', '先别改', '改到周日或周一', '到八点', '2月30号', '不去了', '今晚六点左右']) {
      await fill(invalid);
      expect(button('加入日程').disabled).toBe(true);
    }
    await click('稍后补充');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('跨年改日期只换日期，两个时段不能推断为一个区间', () => {
    const draft = {day: '2026-12-31', period: '', range: {start: '18:00', end: '21:00'}};
    expect(timeAnswer('改到1月2号', draft.day, draft)).toMatchObject({day:'2027-01-02',range:draft.range});
    expect(timeAnswer('六点或九点', draft.day, draft).range).toBeNull();
    expect(timeAnswer('到上午七点', draft.day, draft).range).toBeNull();
    expect(timeAnswer('改到明天', draft.day, {...draft, range:null}, true)).toEqual({day:'2027-01-01',period:'',range:null});
    expect(timeAnswer('明天', draft.day, { ...draft, range: null })).toMatchObject({ day:'2027-01-01', partial:true });
  });

  it('改约以原记录参考日计算，拒绝含糊日期，切换手选后提交修正日期', async () => {
    await save();
    for (const reply of ['改到2月30日晚上六点', '周日或下周一六点', '下周六点左右']) {
      await fill(reply);
      expect(button('加入日程').disabled).toBe(true);
    }
    await fill('改到周日晚上六点到十点');
    expect(container.textContent).toContain('周日');
    expect(container.textContent).toContain('18:00–22:00');
    await click('手选时间');
    expect(invoke).not.toHaveBeenCalled();
    await click('加入日程');
    expect(invoke).toHaveBeenCalledWith('schedule_preview', { input: expect.objectContaining({
      startMs: stamp('2026-12-20', '18:00'), endMs: stamp('2026-12-20', '22:00'),
    }) });
  });

  it('Esc 暂收补问，继续后保留时间，输入法回车不提交', async () => {
    await save();
    await fill('六点到十点');
    const field = container.querySelector('input')!;
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', isComposing: true }));
      field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
    });
    expect(container.querySelector('input')).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('.time-resume')!.click());
    expect(container.querySelector('input')?.value).toBe('六点到十点');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('关闭后只在周六显示时间待定，重开使用原备忘，确认一次可撤销', async () => {
    await save();
    expect(container.textContent).toContain('周六晚上');
    expect(container.textContent).toContain('几点');
    await click('稍后补充');
    expect(container.textContent).toBe('');
    expect(invoke).not.toHaveBeenCalled();
    expect(projectAgenda([item], day, now).work).toHaveLength(1);
    expect(projectAgenda([item], reference, now).work).toHaveLength(0);
    expect(JSON.stringify(localStorage)).not.toContain(memo.plain);
    await act(async () => requestMemoTime(memo, day));
    await fill('六点到十点');
    expect(container.textContent).toContain('18:00–22:00');
    expect(invoke).not.toHaveBeenCalled();
    await act(async () => { button('加入日程').click(); button('加入日程').click(); });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenNthCalledWith(1, 'schedule_preview', { input: {
      action: 'add', sourceId: memo.id, sourceRev: memo.rev, title: '上班',
      startMs: stamp(day, '18:00'), endMs: stamp(day, '22:00'),
    } });
    expect(invoke).toHaveBeenNthCalledWith(2, 'schedule_confirm', { token: 'token-1' });
    expect(changed).toHaveBeenCalledOnce();
    await click('撤销');
    expect(invoke).toHaveBeenLastCalledWith('schedule_undo', { undoId: 'undo-1' });
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('先改为无效答复再手选，旧时段不能默默写入', async () => {
    await save();
    await fill('6到10');
    await click('手选时间');
    await click('输入时间');
    await fill('还没定');
    await click('手选时间');
    expect(button('加入日程').disabled).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('手选时间，展示两件事后选择仍然加入，只确认新增', async () => {
    conflicts = [meeting];
    await save();
    await click('手选时间');
    await fill('18:00', '开始时间');
    await fill('17:30', '结束时间（选填）');
    expect(button('加入日程').disabled).toBe(true);
    await fill('22:00', '结束时间（选填）');
    await click('加入日程');
    expect(invoke).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('新增18:00–22:00上班');
    expect(container.textContent).toContain('已有19:00–20:00讨论会');
    await click('仍然加入');
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenLastCalledWith('schedule_confirm', { token: 'token-1' });
  });

  it('冲突改时间后重新检查，不再确认旧预览', async () => {
    conflicts = [meeting];
    await save({ ...memo, plain: '周六晚上六点到十点上班' });
    await click('加入日程');
    await click('改时间');
    conflicts = [];
    await fill('20:00', '开始时间');
    await click('加入日程');
    expect(invoke).toHaveBeenNthCalledWith(2, 'schedule_preview', { input: expect.objectContaining({
      startMs: stamp(day, '20:00'), endMs: stamp(day, '22:00'), action: 'add',
    }) });
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it('存储层识别出重复日程时保留原文，不再保留第二份待补时间', async () => {
    await save();
    await fill('六点到十点');
    vi.mocked(invoke).mockResolvedValueOnce({ token: 'same', conflicts: [] })
      .mockResolvedValueOnce({ duplicate: true, undoId: null });
    await click('加入日程');
    expect(container.textContent).toContain('已有这项安排');
    expect(projectAgenda([item], day, now).work).toHaveLength(0);
    expect(projectAgenda([item], day, now).notes).toHaveLength(1);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('新的备忘替换旧追问后，不再写入晚到的预览', async () => {
    await save();
    await fill('六点到十点');
    let resolve!: (value: unknown) => void;
    vi.mocked(invoke).mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    await click('加入日程');
    await save({ ...memo, id: 'm2', plain: '明天开会' });
    await act(async () => resolve({ token: 'old', conflicts: [] }));
    expect(container.textContent).toContain('几点开会');
    expect(invoke).toHaveBeenCalledOnce();
  });

  it('原文修订失效时不确认，保留补充输入', async () => {
    await save();
    await fill('六点到十点');
    vi.mocked(invoke).mockRejectedValueOnce('stale_revision');
    await click('加入日程');
    expect(container.textContent).toContain('有变化');
    expect(container.textContent).toContain('18:00–22:00');
    expect(invoke).toHaveBeenCalledOnce();
  });

  it('安静模式下可以从待办主动补时间，普通任务、随手记和遮挡内容不会追问', async () => {
    await save({ ...memo, plain: '买洗衣液' }, false);
    expect(projectAgenda([item], reference, now).tasks).toHaveLength(1);
    await save({ ...memo, plain: '周六买洗衣液' }, false);
    expect(projectAgenda([item], reference, now).loose).toHaveLength(0);
    expect(projectAgenda([item], day, now).loose).toHaveLength(1);
    await save({ ...memo, plain: '随手记灵感' }, false);
    expect(projectAgenda([item], reference, now).notes).toHaveLength(1);
    await save({ ...memo, masked: true }, false);
    saveProfile({ ...defaultProfile, questions: 'quiet' });
    await save(memo, false);
    expect(container.textContent).toBe('');
    await act(async () => requestMemoTime(memo, day));
    expect(container.textContent).toContain('几点上班');
  });
});
