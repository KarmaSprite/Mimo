// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { Navigation } from './Today';

it('主导航按方向键只移动焦点，不触发页面或专注，中文输入时不截键', () => {
  const host = document.createElement('div');
  document.body.append(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(host);
  const choose = vi.fn();
  try {
    act(() => root.render(<Navigation current="today" narrow={false} toggle={() => {}} choose={choose} />));
    const today = host.querySelector<HTMLButtonElement>('.nav-today')!;
    function key(value: string, composing = false) {
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, isComposing: composing }));
    }
    today.focus();
    key('ArrowDown', true);
    expect(document.activeElement).toBe(today);
    key('ArrowUp');
    expect(document.activeElement).toBe(host.querySelector('.nav-settings'));
    key('Home');
    key('ArrowDown');
    expect(document.activeElement).toBe(host.querySelector('.nav-schedule'));
    expect(choose).not.toHaveBeenCalled();
    (document.activeElement as HTMLButtonElement).click();
    expect(choose).toHaveBeenCalledExactlyOnceWith('schedule');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
