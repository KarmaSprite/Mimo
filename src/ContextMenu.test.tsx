// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ContextMenu } from './ContextMenu';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<>
    <textarea defaultValue="周六晚上上班" />
    <button type="button" className="memo-row" data-masked><span className="row-title">已隐藏</span></button>
    <ContextMenu />
  </>));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function rightClick(el: Element) {
  const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 900, clientY: 600 });
  act(() => { el.dispatchEvent(e); });
  expect(e.defaultPrevented).toBe(true);
}

it('空白无菜单，隐藏备忘只可打开，Esc 收起菜单', () => {
  rightClick(host);
  expect(document.querySelector('[role=menu]')).toBeNull();
  rightClick(host.querySelector('button')!);
  expect(document.querySelector('[role=menu]')?.textContent).toBe('打开备忘');
  act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(document.querySelector('[role=menu]')).toBeNull();
});

it('右键保留选区，剪贴板返回前改变选区时不会覆盖新位置', async () => {
  const field = host.querySelector('textarea')!;
  field.focus();
  field.setSelectionRange(0, 2);
  let resolve!: (value: string) => void;
  const readText = vi.fn(() => new Promise<string>(done => { resolve = done; }));
  vi.stubGlobal('navigator', { clipboard: { readText } });
  const pasted = vi.fn();
  field.addEventListener('paste', pasted);
  rightClick(field);
  expect(document.activeElement).toBe(field);
  expect(readText).not.toHaveBeenCalled();
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[role=menuitem]')];
  expect(buttons.find(b => b.textContent?.startsWith('剪切'))?.disabled).toBe(false);
  act(() => buttons.find(b => b.textContent?.startsWith('粘贴'))!.click());
  expect(readText).toHaveBeenCalledOnce();
  field.setSelectionRange(3, 4);
  await act(async () => resolve('替换'));
  expect(pasted).not.toHaveBeenCalled();
  expect(field.value).toBe('周六晚上上班');
  rightClick(field);
  act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })); });
  act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(field.selectionEnd - field.selectionStart).toBe(field.value.length);
});

it('键盘呼出后跳过禁用项，空格执行一次，保留文字焦点', async () => {
  const field = host.querySelector('textarea')!;
  field.focus();
  field.setSelectionRange(0, 0);
  act(() => { field.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
  const first = document.querySelector('[role=menuitem]:enabled');
  expect(first?.getAttribute('data-active')).toBe('true');
  for (const key of ['End', ' ']) {
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
  }
  expect(document.querySelector('[role=menu]')).toBeNull();
  expect(document.activeElement).toBe(field);
  expect(field.selectionEnd).toBe(field.value.length);
});
