// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { closeHistory } from '@tiptap/pm/history';
import type { Editor } from '@tiptap/react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Capture } from './desktop';
import { maskPreview, textDocument } from './memoUi';
import { changeMemo, getMemo, listMemos, readImage, saveMemo, watchMemos, type Memo } from './memos';
import { MainWindow, QuickWindow } from './windows';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('./memos', () => ({
  changeMemo: vi.fn(), getMemo: vi.fn(), listMemos: vi.fn(), saveMemo: vi.fn(), watchMemos: vi.fn(), readImage: vi.fn(),
}));

let container: HTMLDivElement;
let root: Root;
const handlers = new Map<string, (payload: unknown) => void>();
const fixture = '明天下午两点答辩。';
const memo: Memo = {
  id: 'fixture', rev: 1, title: '校内试写', plain: fixture, body: textDocument(fixture),
  masked: false, pinned: false, archived: false, deletedMs: null, updatedMs: 1797105600000, attachments: [],
};

function emitCapture(capture: Capture) {
  const handler = handlers.get('capture');
  if (!handler) throw new Error('快记未监听 capture');
  handler(capture);
}

function textarea() {
  const field = container.querySelector('textarea');
  if (!field) throw new Error('找不到输入框');
  return field;
}

function button(label: string) {
  const found = [...container.querySelectorAll('button')].find((item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label);
  if (!found) throw new Error(`找不到按钮 ${label}`);
  return found;
}

function inputText(field: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

function paste(target: HTMLElement, files: File[], data: Record<string, string> = {}) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files, getData: (type: string) => data[type] ?? '' } });
  target.dispatchEvent(event);
}

async function openFixture() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  const first = container.querySelector<HTMLButtonElement>('.memo-row');
  if (!first) throw new Error('找不到备忘行');
  await act(async () => first.click());
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);

  vi.mocked(invoke).mockImplementation(async (command) => (command === 'hotkey_available' ? false : undefined) as never);
  vi.mocked(listen).mockImplementation(async (event, callback) => {
    handlers.set(event, (payload) => callback({ event, id: 0, payload: payload as never }));
    return () => { handlers.delete(event); };
  });
  vi.mocked(listMemos).mockResolvedValue([]);
  vi.mocked(watchMemos).mockResolvedValue(() => undefined);
  vi.mocked(getMemo).mockResolvedValue(memo);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('主窗日程和备忘导航', () => {
  it('默认显示日程，能回查同一备忘、返回日程、切回备忘列表', async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === 'schedule_day') return { items: [{
        id: 'memo:fixture', rev: 1, kind: 'unassigned', title: memo.title, sourceId: memo.id,
        sourceRev: 1, sourceLabel: '备忘', bucket: 'note', conflictWith: [], reminderMin: null,
        evidence: fixture, startMs: null, endMs: null, dueMs: null,
      }] } as never;
      return false as never;
    });
    await act(async () => root.render(<MainWindow desktop />));
    const menuButton = container.querySelector<HTMLButtonElement>('.desk-menu .menu-toggle')!;
    expect(menuButton.getAttribute('aria-label')).toBe('Mimo 菜单');
    await act(async () => menuButton.click());
    expect(menuButton.getAttribute('aria-expanded')).toBe('true');
    await act(async () => { menuButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(menuButton.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.desk-menu .brand-mark')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.page-nav')).toBeNull();
    expect(container.querySelector('.main-workspace')).toBeNull();
    await act(async () => button('打开原文').click());
    expect(vi.mocked(getMemo).mock.calls.at(-1)?.[0]).toBe(memo.id);
    await act(async () => button('返回日程').click());
    expect(button('日程').getAttribute('aria-current')).toBe('page');
    await act(async () => button('备忘').click());
    expect(container.querySelector('.main-workspace')).not.toBeNull();
  });

  it('启动和从原文返回不请求排程建议，主动点击日程才请求', async () => {
    localStorage.removeItem('deskplan.suggestions.disabled');
    const candidate = {
      id: 'memo:fixture', rev: 1, day: '', kind: 'unassigned', title: memo.title,
      sourceRev: 1, sourceId: memo.id, sourceLabel: '备忘', bucket: 'action', conflictWith: [],
      evidence: fixture, reminderMin: null, startMs: null, endMs: null, dueMs: null,
    };
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === 'schedule_day') return { ...(args ?? {}), items: [candidate] } as never;
      if (command === 'plan_candidates') return [candidate] as never;
      return false as never;
    });
    await act(async () => root.render(<MainWindow desktop />));
    expect(invoke).not.toHaveBeenCalledWith('plan_candidates', expect.anything());
    await act(async () => button('打开原文').click());
    await act(async () => button('返回日程').click());
    expect(invoke).not.toHaveBeenCalledWith('plan_candidates', expect.anything());
    await act(async () => button('备忘').click());
    await act(async () => button('日程').click());
    expect(invoke).toHaveBeenCalledWith('plan_candidates', { day: expect.any(String) });
    expect(container.querySelector('[aria-label="排程建议"]')).not.toBeNull();
  });
});

describe('快记窗口', () => {
  it('两项监听均就绪后读取缓存选区，收到 dismiss 后清空', async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === 'quick_ready') {
        expect(handlers.has('dismiss')).toBe(true);
        emitCapture({ captureId: 1, kind: 'selected', text: fixture });
      }
      return undefined as never;
    });

    await act(async () => root.render(<QuickWindow />));

    expect(container.querySelector('.quick-header h1')?.textContent).toBe('mimo 快记');
    expect(container.querySelector('.quick-header .brand-mark')?.getAttribute('aria-hidden')).toBe('true');
    expect(invoke).toHaveBeenCalledExactlyOnceWith('quick_ready');
    expect(vi.mocked(listen).mock.calls.map(([name, , options]) => [name, options])).toEqual([
      ['capture', { target: 'quick' }],
      ['dismiss', { target: 'quick' }],
    ]);
    expect(document.activeElement).toBe(textarea());
    expect(textarea().value).toBe(fixture);

    await act(async () => handlers.get('dismiss')?.(null));
    expect(textarea().value).toBe('');
    expect(listen).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['empty', '没有选中文字'],
    ['unsupported', '请先复制再粘贴'],
    ['protected', '受保护的输入框'],
    ['timeout', '获取选区超时'],
    ['manual', '输入文字'],
  ] as const)('收到 %s 时清空输入并显示对应提示', async (kind, status) => {
    await act(async () => root.render(<QuickWindow />));
    await act(async () => emitCapture({ captureId: 1, kind: 'selected', text: fixture }));
    await act(async () => emitCapture({ captureId: 1, kind, text: '合成旧文本' }));

    expect(textarea().value).toBe('');
    expect(container.querySelector('[role="status"]')?.textContent).toContain(status);
  });

  it('卸载时清理已注册和仍在等待的监听，不再发送就绪命令', async () => {
    const lateUnlisten = vi.fn();
    let finishRegistration: (() => void) | undefined;
    vi.mocked(listen).mockImplementationOnce(() => new Promise((resolve) => {
      finishRegistration = () => resolve(lateUnlisten);
    }));

    await act(async () => root.render(<QuickWindow />));
    expect(handlers.has('dismiss')).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith('quick_ready');

    await act(async () => root.unmount());
    expect(handlers.size).toBe(0);
    await act(async () => finishRegistration?.());
    expect(lateUnlisten).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalledWith('quick_ready');
  });

  it('输入法组合期间保留 Esc，普通 Esc 收起快记', async () => {
    await act(async () => root.render(<QuickWindow />));
    await act(async () => {
      textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }));
    });
    expect(invoke).not.toHaveBeenCalledWith('hide_window');

    await act(async () => {
      textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(invoke).toHaveBeenCalledWith('hide_window');

    await act(async () => button('打开主窗').click());
    expect(invoke).toHaveBeenCalledWith('open_main');
  });

  it('输入法选词不提交，点击和回车只保存一次，写入失败的快记可原 ID 重试', async () => {
    vi.mocked(saveMemo).mockRejectedValueOnce('write_failed').mockResolvedValueOnce(memo);
    await act(async () => root.render(<QuickWindow />));
    await act(async () => emitCapture({ captureId: 1, kind: 'selected', text: fixture }));

    await act(async () => {
      textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }));
    });
    expect(saveMemo).not.toHaveBeenCalled();

    await act(async () => {
      textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      button('保存').click();
    });
    expect(saveMemo).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('本地写入失败');
    await act(async () => handlers.get('dismiss')?.(null));
    await act(async () => emitCapture({ captureId: 1, kind: 'empty', text: '合成旧文本' }));
    expect(textarea().value).toBe(fixture);
    expect(container.textContent).toContain('保留了上次待保存的草稿');

    await act(async () => button('重试').click());
    expect(vi.mocked(saveMemo).mock.calls[1]?.[0]).toEqual(vi.mocked(saveMemo).mock.calls[0]?.[0]);
    expect(textarea().value).toBe('');
    expect(container.textContent).toContain('已保存到本机');
  });

  it('快记失焦拒绝操作时不误报遮挡成功', async () => {
    vi.mocked(listMemos).mockResolvedValue([memo]);
    vi.mocked(getMemo).mockResolvedValue(memo);
    vi.mocked(changeMemo).mockRejectedValueOnce('quick_inactive');
    await act(async () => root.render(<QuickWindow />));
    await openFixture();
    await act(async () => button('开启遮挡').click());
    expect(button('开启遮挡')).toBeDefined();
    expect(container.textContent).toContain('遮挡状态未更改');
    expect(container.textContent).not.toContain('已开启遮挡');
  });

  it('切换到遮挡时眼睛按钮保持原位，悬停后才读取，移出和失焦撤回预览', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.mocked(listMemos).mockResolvedValue([memo]);
    vi.mocked(changeMemo).mockResolvedValue(maskPreview({ ...memo, rev: 2 }));
    let finishReveal: ((memo: Memo) => void) | undefined;
    vi.mocked(getMemo).mockImplementation(async (_id, reveal) => reveal ? await new Promise((resolve) => { finishReveal = resolve; }) : memo);

    await act(async () => root.render(<QuickWindow />));
    await openFixture();
    expect(container.textContent).toContain(fixture);
    const eye = button('开启遮挡');
    await act(async () => eye.click());
    expect(button('关闭遮挡')).toBe(eye);
    expect(container.textContent).not.toContain(fixture);
    expect(getMemo).not.toHaveBeenCalledWith(memo.id, true);

    await act(async () => eye.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })));
    expect(getMemo).toHaveBeenCalledWith(memo.id, true);
    await act(async () => eye.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body })));
    await act(async () => finishReveal?.(memo));
    expect(container.textContent).not.toContain(fixture);

    await act(async () => eye.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })));
    await act(async () => finishReveal?.(memo));
    expect(container.textContent).toContain(fixture);
    await act(async () => window.dispatchEvent(new Event('blur')));
    expect(container.textContent).not.toContain(fixture);
  });
});

describe('主窗口', () => {
  it('空白启动，开窗与收起不删除当前文字', async () => {
    await act(async () => root.render(<MainWindow desktop initialPage="list" />));
    expect(textarea().value).toBe('');
    expect(container.textContent).toContain('快捷键未启用');

    await act(async () => inputText(textarea(), fixture));
    await act(async () => button('日程').click());
    await act(async () => button('收起主窗').click());
    expect(invoke).not.toHaveBeenCalledWith('open_quick');
    expect(invoke).toHaveBeenCalledWith('hide_window');
    expect(textarea().value).toBe(fixture);
  });

  it('置顶后继续编辑采用动作返回的新修订号', async () => {
    vi.mocked(listMemos).mockResolvedValue([memo]);
    vi.mocked(changeMemo).mockResolvedValue({ ...memo, pinned: true, rev: 2 });
    vi.mocked(saveMemo).mockResolvedValue({ ...memo, pinned: true, rev: 3, title: '中文新标题' });
    await act(async () => root.render(<MainWindow desktop initialPage="list" />));
    await openFixture();
    await act(async () => container.querySelector('summary')?.click());
    await act(async () => button('置顶').click());
    expect(changeMemo).toHaveBeenCalledWith(expect.objectContaining({ rev: 1 }), 'pin');

    const title = container.querySelector<HTMLInputElement>('[aria-label="备忘标题"]');
    if (!title) throw new Error('找不到备忘标题');
    await act(async () => inputText(title, '中文新标题'));
    await act(async () => button('返回列表').click());
    expect(saveMemo).toHaveBeenCalledWith(expect.objectContaining({ title: '中文新标题', expectedRevision: 2 }));
  });

  it('跨窗遮挡事件撤下列表和当前正文，主窗不请求私密文本', async () => {
    vi.mocked(listMemos).mockResolvedValue([memo]);
    await act(async () => root.render(<MainWindow desktop initialPage="list" />));
    await openFixture();
    expect(container.textContent).toContain(fixture);

    const redacted = maskPreview({ ...memo, rev: 2 });
    vi.mocked(listMemos).mockResolvedValue([redacted]);
    vi.mocked(getMemo).mockResolvedValue(redacted);
    const listener = vi.mocked(watchMemos).mock.calls[0]?.[0];
    await act(async () => listener({ id: memo.id, rev: 2, masked: true, source: 'quick' }));

    expect(container.textContent).toContain('已隐藏');
    expect(container.textContent).not.toContain(fixture);
    expect(container.textContent).not.toContain(memo.title);
    expect(getMemo).not.toHaveBeenCalledWith(memo.id, true);
  });

  it('跨窗遮挡时封存失败草稿，解除后可复制或放弃，保留新的已保存版本', async () => {
    vi.mocked(listMemos).mockResolvedValue([memo]);
    vi.mocked(saveMemo).mockRejectedValue('stale_revision');
    await act(async () => root.render(<MainWindow desktop initialPage="list" />));
    await openFixture();

    const draft = '冲突的合成草稿';
    const title = () => container.querySelector<HTMLInputElement>('[aria-label="备忘标题"]');
    const originalTitle = title();
    if (!originalTitle) throw new Error('找不到备忘标题');
    await act(async () => inputText(originalTitle, draft));
    await act(async () => button('返回列表').click());
    expect(saveMemo).toHaveBeenCalledTimes(1);
    expect(button('复制草稿')).toBeDefined();

    const redacted = maskPreview({ ...memo, rev: 2 });
    const listener = vi.mocked(watchMemos).mock.calls[0]?.[0];
    vi.mocked(listMemos).mockResolvedValue([redacted]);
    vi.mocked(getMemo).mockResolvedValue(redacted);
    await act(async () => listener({ id: memo.id, rev: 2, masked: true, source: 'quick' }));

    expect(title()).toBeNull();
    expect(container.innerHTML).not.toContain(draft);
    expect(container.textContent).not.toContain('复制草稿');
    expect(container.textContent).toContain('解除遮挡后可处理');

    const latest = { ...memo, title: '其他窗口已保存的标题', rev: 3 };
    vi.mocked(listMemos).mockResolvedValue([latest]);
    vi.mocked(getMemo).mockResolvedValue(latest);
    await act(async () => listener({ id: memo.id, rev: 3, masked: false, source: 'quick' }));
    expect(title()?.value).toBe(latest.title);
    expect(title()?.readOnly).toBe(true);

    await act(async () => button('复制草稿').click());
    expect(textarea().value).toBe(`${draft}\n${fixture}`);
    await act(async () => button('放弃草稿').click());
    expect(title()?.value).toBe(latest.title);
    expect(title()?.readOnly).toBe(false);
    expect(saveMemo).toHaveBeenCalledTimes(1);
  });

  it('保存和重开保留正文加粗、清单与撤销结果，粘贴只接收文字', async () => {
    vi.mocked(listMemos).mockResolvedValue([memo]);
    vi.mocked(saveMemo).mockImplementation(async (snapshot) => {
      const saved = { ...memo, rev: 2, plain: snapshot.plain, body: snapshot.body };
      vi.mocked(getMemo).mockResolvedValue(saved);
      return saved;
    });
    await act(async () => root.render(<MainWindow desktop initialPage="list" />));
    await openFixture();
    const field = container.querySelector<HTMLElement & { editor: Editor }>('.tiptap');
    if (!field) throw new Error('找不到富文本编辑器');

    await act(async () => {
      field.editor.commands.setTextSelection({ from: 1, to: fixture.length + 1 });
      field.editor.commands.toggleBold();
      field.editor.commands.toggleTaskList();
      field.editor.commands.setTextSelection(fixture.length + 3);
      field.editor.view.dispatch(closeHistory(field.editor.state.tr));
      paste(field, [], { 'text/plain': '合成粘贴', 'text/html': '<a href="https://example.invalid/">远程链接</a>' });
    });
    expect(field.querySelector('strong')?.textContent).toContain(fixture);
    expect(field.querySelector('ul[data-type="taskList"]')).not.toBeNull();
    expect(field.textContent).toContain('合成粘贴');
    expect(field.querySelector('a')).toBeNull();

    await act(async () => field.editor.commands.undo());
    expect(field.textContent).not.toContain('合成粘贴');
    await act(async () => button('返回列表').click());
    expect(saveMemo).toHaveBeenCalled();
    await openFixture();
    expect(container.querySelector('.tiptap strong')?.textContent).toBe(fixture);
    expect(container.querySelector('.tiptap ul[data-type="taskList"]')).not.toBeNull();
  });

  it('粘贴图片随备忘发送，重开只在展开时读图，收起移除预览', async () => {
    const file = new File(['synthetic image fixture'], 'fixture.png', { type: 'image/png' });
    const attachment = { id: 'synthetic-image', mime: file.type };
    const withImage = { ...memo, attachments: [attachment] };
    const imageUrl = 'data:image/png;base64,AA==';
    vi.mocked(saveMemo).mockImplementation(async () => {
      vi.mocked(listMemos).mockResolvedValue([withImage]);
      vi.mocked(getMemo).mockResolvedValue(withImage);
      return withImage;
    });
    vi.mocked(readImage).mockResolvedValue(imageUrl);

    await act(async () => root.render(<MainWindow desktop initialPage="list" />));
    await act(async () => {
      inputText(textarea(), fixture);
      paste(textarea(), [file]);
    });
    await act(async () => button('保存').click());
    expect(saveMemo).toHaveBeenCalledWith(expect.objectContaining({ plain: fixture, images: [file] }));

    await openFixture();
    expect(readImage).not.toHaveBeenCalled();
    await act(async () => button('展开图片 1').click());
    expect(readImage).toHaveBeenCalledWith(memo.id, attachment);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(imageUrl);
    await act(async () => button('收起图片 1').click());
    expect(container.querySelector('img')).toBeNull();
  });
});
