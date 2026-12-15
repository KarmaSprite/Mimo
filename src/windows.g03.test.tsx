// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { Editor } from '@tiptap/react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import acceptance from '../examples/acceptance.json';
import candidates from '../examples/candidate.json';
import type { Capture } from './desktop';
import { textDocument } from './memoUi';
import type { Memo, Save } from './memos';
import type { Proposal, Review } from './understanding';
import { MainWindow, QuickWindow } from './windows';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

const clock = new Date(acceptance.clock);
const reference = '2026-12-14';
const notice = acceptance.cases.find(({ id }) => id === 'M05')?.action_or_input;
if (!notice) throw new Error('缺少 M05 合成通知');

const memo: Memo = {
  id: 'm05', rev: 1, title: '', plain: notice, body: textDocument(notice),
  masked: false, pinned: false, archived: false, deletedMs: null, updatedMs: clock.valueOf(), attachments: [],
};
const blankReview: Review = { items: [], question: null, notice: '', results: [], queryDay: null, receipt: null };
const query = '我明天有什么';
const m05Items: Review['items'] = candidates.items.map((candidate, index) => {
  const value: Proposal = {
    kind: index === 0 ? 'event' : 'action', intent: index === 0 ? 'change' : 'add',
    title: candidate.title, evidence: candidate.evidence, timeText: candidate.when ?? candidate.due,
    startMs: index === 0 ? Date.parse('2026-12-17T14:00:00+08:00') : null,
    endMs: index === 0 ? Date.parse('2026-12-17T15:35:00+08:00') : null,
    dueMs: index === 1 ? Date.parse('2026-12-18T17:00:00+08:00') : null,
    day: null, minutes: null, place: candidate.place, target: candidate.target, issues: [],
  };
  return { token: index === 0 ? 'course' : 'report', value, previous: null, blocked: false };
});

type InvokeArgs = Parameters<typeof invoke>[1];
const replies = new Map<string, (args: InvokeArgs) => unknown>();
const deliveries = new Map<string, (payload: unknown) => void>();
let container: HTMLDivElement;
let root: Root;

function select<E extends Element>(selector: string, scope: ParentNode = container) {
  const element = scope.querySelector<E>(selector);
  if (!element) throw new Error('找不到元素 ' + selector);
  return element;
}

function button(label: string, scope: ParentNode = container) {
  const element = Array.from(scope.querySelectorAll('button')).find(
    (item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label,
  );
  if (!element) throw new Error('找不到按钮 ' + label);
  return element;
}

function commands(command: string) {
  return vi.mocked(invoke).mock.calls.filter(([name]) => name === command);
}

function input(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, text);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

function keyboard(field: HTMLElement, options: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options });
  field.dispatchEvent(event);
  return event;
}

function clipboardPaste(field: HTMLElement, text: string) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { files: [], getData: (type: string) => type === 'text/plain' ? text : '' },
  });
  field.dispatchEvent(event);
}

function capture(kind: Capture['kind'], text = '') {
  const deliver = deliveries.get('capture');
  if (!deliver) throw new Error('快记尚未订阅选区');
  deliver({ kind, text });
}

function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function elapse(milliseconds: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); });
}

async function openEditor(initial = memo) {
  replies.set('memo_list', () => [initial]);
  replies.set('memo_get', () => initial);
  await act(async () => root.render(<MainWindow desktop initialPage="list" />));
  await elapse(0);
  await act(async () => select<HTMLButtonElement>('.memo-row').click());
}

function editedMemo(args: InvokeArgs, before = memo): Memo {
  if (!args || !('input' in args)) throw new Error('缺少备忘写入载荷');
  const { title, body, plain, reference } = args.input as Save;
  return { ...before, title, body, plain, reference: reference ?? before.reference, rev: before.rev + 1 };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(clock);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  replies.clear();
  deliveries.clear();

  replies.set('hotkey_available', () => false);
  replies.set('memo_list', () => []);
  replies.set('memo_get', () => memo);
  replies.set('memo_save', () => memo);
  replies.set('interpret_preview', () => blankReview);
  replies.set('interpret_memo', () => blankReview);
  vi.mocked(invoke).mockImplementation(async (command, args) => replies.get(command)?.(args) as never);
  vi.mocked(listen).mockImplementation(async (name, callback) => {
    deliveries.set(name, (payload) => callback({ event: name, id: 0, payload: payload as never }));
    return () => { deliveries.delete(name); };
  });

  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('G03 输入和剪贴板', () => {
  it('组合输入、选词、连续编辑与换行只触发一次停顿后的本地解析', async () => {
    await act(async () => root.render(<MainWindow desktop initialPage="list" />));
    const field = select<HTMLTextAreaElement>('textarea');
    await act(async () => input(field, '明'));
    await elapse(300);
    await act(async () => {
      field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      input(field, '明天');
    });
    await elapse(1200);
    expect(commands('interpret_preview')).toHaveLength(0);
    expect(button('保存').disabled).toBe(true);
    expect(button('仅保存').disabled).toBe(true);
    await act(async () => {
      expect(keyboard(field, { isComposing: true }).defaultPrevented).toBe(false);
      expect(keyboard(field, {}).defaultPrevented).toBe(false);
      field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      expect(keyboard(field, { keyCode: 229 }).defaultPrevented).toBe(false);
    });

    await elapse(300);
    await act(async () => {
      expect(keyboard(field, { shiftKey: true }).defaultPrevented).toBe(false);
      input(field, '明天\n交报告');
    });
    await elapse(300);
    await act(async () => input(field, '明天'));
    await elapse(499);
    expect(commands('interpret_preview')).toHaveLength(0);
    await elapse(1);
    expect(commands('interpret_preview')).toEqual([
      ['interpret_preview', { text: '明天', reference, selected: false }],
    ]);
    expect(commands('interpret_memo')).toHaveLength(0);
    expect(commands('memo_save')).toHaveLength(0);
  });

  it('仅保存写入原文并跳过整理', async () => {
    await act(async () => root.render(<MainWindow desktop initialPage="list" />));
    const field = select<HTMLTextAreaElement>('textarea');
    await act(async () => input(field, notice));
    await act(async () => input(select<HTMLInputElement>('input[aria-label="参考日"]'), '2026-12-12'));
    await elapse(500);
    expect(commands('interpret_preview')).toHaveLength(1);

    await act(async () => button('仅保存').click());
    expect(commands('memo_save')).toEqual([['memo_save', {
      input: expect.objectContaining({ plain: notice, selected: false, reference: '2026-12-12' }),
    }]]);
    expect(commands('interpret_memo')).toHaveLength(0);
    expect(commands('confirm_suggestion')).toHaveLength(0);
    expect(field.value).toBe('');
    expect(container.textContent).toContain('已保存到本机');
  });

  it.each([false, true])('同一句查询的粘贴标记随预览和保存传递（粘贴 %s）', async (pasted) => {
    replies.set('interpret_preview', () => pasted ? blankReview : { ...blankReview, queryDay: '2026-12-15' });
    await act(async () => root.render(<MainWindow desktop initialPage="list" />));
    const field = select<HTMLTextAreaElement>('textarea');
    await act(async () => {
      if (pasted) clipboardPaste(field, query);
      input(field, query);
    });
    await elapse(500);
    expect(commands('interpret_preview')).toEqual([['interpret_preview', { text: query, reference, selected: pasted }]]);
    expect(Boolean(container.querySelector('[aria-label="本地预览"]'))).toBe(!pasted);

    await act(async () => keyboard(field, {}));
    expect(commands('memo_save')).toEqual([['memo_save', { input: expect.objectContaining({ plain: query, selected: pasted, reference }) }]]);
    expect(commands('interpret_memo')).toEqual([['interpret_memo', {
      input: expect.objectContaining({ id: memo.id, rev: memo.rev, selected: pasted, reference, trigger: 'save' }),
    }]]);
    expect(commands('confirm_suggestion')).toHaveLength(0);
  });

  it('无选区时直到主动点击才读取剪贴板，并粘贴到当前文字选区', async () => {
    const readText = vi.fn().mockResolvedValue('粘贴\r\n内容');
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { readText } }));
    await act(async () => root.render(<QuickWindow />));
    await act(async () => capture('unsupported', '不得沿用的旧文字'));
    const field = select<HTMLTextAreaElement>('textarea');
    expect(field.value).toBe('');
    expect(readText).not.toHaveBeenCalled();
    expect(commands('interpret_preview')).toHaveLength(0);

    await act(async () => input(field, '前旧后'));
    field.setSelectionRange(1, 2);
    await act(async () => button('粘贴文字').click());
    expect(readText).toHaveBeenCalledTimes(1);
    expect(field.value).toBe('前粘贴\n内容后');
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe('前粘贴\n内容'.length);
    await elapse(500);
    expect(commands('interpret_preview')).toEqual([
      ['interpret_preview', { text: field.value, reference, selected: true }],
    ]);
    expect(commands('memo_save')).toHaveLength(0);
    expect(commands('interpret_memo')).toHaveLength(0);
  });

  it('晚到的剪贴板结果不会覆盖输入，也不会渗入下一次快记', async () => {
    const oldRead = defer<string>();
    const nextRead = defer<string>();
    const readText = vi.fn().mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(nextRead.promise).mockRejectedValueOnce(new Error('denied'));
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { readText } }));
    await act(async () => root.render(<QuickWindow />));
    const field = select<HTMLTextAreaElement>('textarea');

    await act(async () => button('粘贴文字').click());
    await act(async () => input(field, '已手输'));
    await act(async () => oldRead.resolve('上次剪贴板的内容'));
    expect(field.value).toBe('已手输');

    await act(async () => button('粘贴文字').click());
    await act(async () => capture('selected', notice));
    await act(async () => nextRead.resolve('另一条旧剪贴板内容'));
    expect(field.value).toBe(notice);
    expect(container.querySelector('[aria-label="粘贴文字"]')).toBeNull();
    await elapse(500);
    expect(commands('interpret_preview')).toEqual([
      ['interpret_preview', { text: notice, reference, selected: true }],
    ]);
    expect(commands('memo_save')).toHaveLength(0);
    expect(commands('interpret_memo')).toHaveLength(0);

    await act(async () => capture('timeout'));
    await act(async () => button('粘贴文字').click());
    expect(field.value).toBe('');
    expect(container.textContent).toContain('请在输入框按 Ctrl + V 粘贴');
  });
});

describe('G03 整理与确认', () => {
  it('M05 按两段原文分别展示，仅确认报告一次并只撤销对应事务', async () => {
    replies.set('interpret_memo', () => ({ ...blankReview, items: m05Items, notice: '样例回放' }));
    replies.set('confirm_suggestion', () => ({ itemId: 'report-item', undoId: 'report-undo', duplicate: false }));
    await act(async () => root.render(<QuickWindow />));
    await act(async () => capture('selected', notice));
    await elapse(500);
    expect(commands('memo_save')).toHaveLength(0);
    expect(commands('interpret_memo')).toHaveLength(0);

    await act(async () => button('保存').click());
    const review = select('[aria-label="整理建议"]');
    expect(review.textContent).toContain('样例回放');
    const cards = Array.from(review.querySelectorAll('article'));
    expect(cards.map((card) => select('h4', card).textContent)).toEqual(candidates.items.map((item) => item.title));
    expect(cards.map((card) => select('blockquote', card).textContent)).toEqual(candidates.items.map((item) => item.evidence));
    for (const item of m05Items) expect(memo.plain).toContain(item.value.evidence);

    await act(async () => {
      const confirm = button('确认此项', cards[1]);
      confirm.click();
      confirm.click();
    });
    expect(commands('confirm_suggestion')).toEqual([['confirm_suggestion', { token: 'report' }]]);
    expect(review.textContent).toContain('已确认事项');
    expect(review.querySelectorAll('article')).toHaveLength(1);
    expect(select('article h4', review).textContent).toBe(candidates.items[0].title);
    await act(async () => button('跳过', review).click());
    await act(async () => button('撤销', review).click());
    expect(commands('confirm_suggestion')).toHaveLength(1);
    expect(commands('undo_suggestion')).toEqual([['undo_suggestion', { undoId: 'report-undo' }]]);
    expect(review.textContent).toContain('已撤销此项');
  });

  it('两条待核对建议各自可跳过，并显示日期、原文时段和时长', async () => {
    const items = m05Items.map((item) => ({
      ...item, blocked: true,
      value: { ...item.value, day: '2026-12-17', startMs: null, endMs: null, dueMs: null, minutes: 95 },
    }));
    replies.set('interpret_memo', () => ({ ...blankReview, items }));
    await act(async () => root.render(<QuickWindow />));
    await act(async () => capture('selected', notice));
    await act(async () => button('保存').click());
    const review = select('[aria-label="整理建议"]');
    const [first, second] = Array.from(review.querySelectorAll('article'));
    expect(first.textContent).toContain('2026-12-17 · 本周四第5、6节 · 95 分钟');
    expect(first.textContent).toContain('待核对');
    expect(second.textContent).toContain('待核对');
    expect(Array.from(review.querySelectorAll('button')).map((item) => item.textContent)).not.toContain('确认此项');

    await act(async () => button('跳过', first).click());
    expect(review.querySelectorAll('article')).toHaveLength(1);
    expect(select('article', review)).toBe(second);
    await act(async () => button('跳过', second).click());
    expect(container.querySelector('[aria-label="整理建议"]')).toBeNull();
    expect(commands('confirm_suggestion')).toHaveLength(0);
  });

  it('晚到的本地预览不能覆盖新输入的显示', async () => {
    const old = defer<Review>();
    replies.set('interpret_preview', (args) => args && 'text' in args && args.text === '旧草稿' ? old.promise :
      { ...blankReview, question: '显示新预览' });

    await act(async () => root.render(<MainWindow desktop initialPage="list" />));
    const field = select<HTMLTextAreaElement>('textarea');
    await act(async () => input(field, '旧草稿'));
    await elapse(500);
    await act(async () => input(field, '新草稿'));
    await elapse(500);
    expect(container.textContent).toContain('显示新预览');
    await act(async () => old.resolve({ ...blankReview, question: '过期预览不得显示' }));
    expect(commands('interpret_preview')).toHaveLength(2);
    expect(container.textContent).toContain('显示新预览');
    expect(container.textContent).not.toContain('过期预览不得显示');
  });

  it('编辑参考日后可重新整理，晚到的旧结果不会覆盖当前结果', async () => {
    const old = defer<Review>();
    replies.set('interpret_memo', (args) => {
      const request = args && 'input' in args ? args.input as { reference: string } : undefined;
      return request?.reference === reference ? old.promise : { ...blankReview, question: '显示新参考日的整理' };
    });
    const before = { ...memo, reference };
    replies.set('memo_save', (args) => editedMemo(args, before));
    await openEditor(before);
    await act(async () => button('整理').click());
    expect(select('[aria-label="整理建议"]').textContent).toContain('正在整理');
    await act(async () => input(select<HTMLInputElement>('input[aria-label="参考日"]'), '2026-12-16'));
    await act(async () => button('整理').click());
    expect(select('[aria-label="整理建议"]').textContent).toContain('显示新参考日的整理');
    await act(async () => old.resolve({ ...blankReview, question: '过期整理不得显示' }));
    expect(commands('interpret_memo')).toEqual([
      ['interpret_memo', { input: expect.objectContaining({ id: memo.id, rev: memo.rev, reference, trigger: 'organize' }) }],
      ['interpret_memo', { input: expect.objectContaining({ id: memo.id, rev: memo.rev + 1, reference: '2026-12-16', trigger: 'organize' }) }],
    ]);
    expect(select('[aria-label="整理建议"]').textContent).toContain('显示新参考日的整理');
    expect(container.textContent).not.toContain('过期整理不得显示');
  });

  it('旧备忘显示当日，改参考日后在整理时先保存日期，重开读取已保存参考日', async () => {
    const dateField = () => select<HTMLInputElement>('input[aria-label="参考日"]');
    const legacy = { ...memo, reference: null };
    const changed = '2024-02-29';
    replies.set('memo_save', (args) => {
      const stored = editedMemo(args, legacy);
      replies.set('memo_get', () => stored);
      return stored;
    });
    await openEditor(legacy);
    expect(dateField().value).toBe(reference);
    for (const invalid of ['1999-01-01', '2100-01-01', '']) {
      await act(async () => input(dateField(), invalid));
      expect(dateField().getAttribute('aria-invalid')).toBe('true');
      expect(button('整理').disabled).toBe(true);
    }
    await act(async () => input(dateField(), changed));
    await elapse(1500);
    expect(commands('memo_save')).toHaveLength(0);
    expect(commands('interpret_memo')).toHaveLength(0);

    await act(async () => button('整理').click());
    expect(commands('memo_save')).toEqual([['memo_save', { input: expect.objectContaining({
      expectedRevision: memo.rev, plain: memo.plain, reference: changed,
    }) }]]);
    expect(commands('interpret_memo')).toEqual([['interpret_memo', { input: expect.objectContaining({
      rev: memo.rev + 1, trigger: 'organize', reference: changed,
    }) }]]);
    await act(async () => button('返回列表').click());
    await elapse(0);
    await act(async () => select<HTMLButtonElement>('.memo-row').click());
    expect(dateField().value).toBe(changed);
  });

  it('上一笔写入完成时延迟组合文字，停顿后只整理带新参考日的最终修订', async () => {
    const before = { ...memo, reference: '2026-12-11' };
    const first = defer<Memo>();
    replies.set('memo_save', (args) => commands('memo_save').length === 1 ?
      first.promise : editedMemo(args, { ...before, rev: before.rev + 1 }));
    await openEditor(before);
    const date = select<HTMLInputElement>('input[aria-label="参考日"]');
    const title = select<HTMLInputElement>('[aria-label="备忘标题"]');
    expect(date.value).toBe(before.reference);
    await act(async () => input(title, '第一次停顿'));
    await elapse(500);
    expect(commands('memo_save')).toHaveLength(1);

    await act(async () => {
      title.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      input(title, 'zheng');
    });
    await act(async () => input(date, '2026-12-13'));
    await act(async () => first.resolve({ ...before, rev: before.rev + 1, title: '第一次停顿' }));
    await elapse(1200);
    expect(commands('memo_save')).toHaveLength(1);
    expect(commands('interpret_memo')).toHaveLength(0);

    await act(async () => {
      input(title, '最终标题');
      title.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    await elapse(499);
    expect(commands('memo_save')).toHaveLength(1);
    await elapse(1);
    expect(commands('memo_save')).toEqual([
      ['memo_save', { input: expect.objectContaining({ expectedRevision: memo.rev, title: '第一次停顿', reference: before.reference }) }],
      ['memo_save', { input: expect.objectContaining({ expectedRevision: memo.rev + 1, title: '最终标题', reference: '2026-12-13' }) }],
    ]);
    expect(commands('interpret_memo')).toEqual([['interpret_memo', { input: expect.objectContaining({
      rev: memo.rev + 2, trigger: 'edit', reference: '2026-12-13',
    }) }]]);
  });

  it('编辑器停顿保存等待选词结束，并将富文本粘贴标为引用材料', async () => {
    replies.set('memo_save', (args) => editedMemo(args));
    await openEditor();
    const title = select<HTMLInputElement>('[aria-label="备忘标题"]');
    const text = select<HTMLElement & { editor: Editor }>('[aria-label="备忘正文"]');
    await act(async () => {
      title.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      input(title, '校内试写');
    });
    await elapse(1000);
    expect(commands('memo_save')).toHaveLength(0);
    expect(commands('interpret_memo')).toHaveLength(0);

    await act(async () => {
      title.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      text.editor.commands.setTextSelection(memo.plain.length + 1);
      clipboardPaste(text, query);
    });
    await elapse(499);
    expect(commands('memo_save')).toHaveLength(0);
    await elapse(1);
    expect(commands('memo_save')).toEqual([['memo_save', { input: expect.objectContaining({
      id: memo.id, expectedRevision: memo.rev, title: '校内试写', plain: expect.stringContaining(query), selected: true,
    }) }]]);
    expect(commands('interpret_memo')).toEqual([['interpret_memo', { input: expect.objectContaining({
      id: memo.id, rev: memo.rev + 1, trigger: 'edit', selected: true,
    }) }]]);
  });
});
