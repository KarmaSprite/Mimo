// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useSurface } from './useSurface';

function Menu({ value }: { value: number | null }) {
  const { shown, surface } = useSurface(value);
  return shown === null ? null : <div {...surface}>{shown}</div>;
}

it('弹层被打断时只保留最后一次打开的内容，开启减少动态立即撤掉退出层', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const original = Element.prototype.animate;
  const mode = document.documentElement.dataset.motion;
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.animate = vi.fn();
  const render = (value: number | null) => act(() => root.render(<Menu value={value} />));
  try {
    render(0);
    render(null);
    expect(host.querySelector('[data-surface=closing][inert]')?.textContent).toBe('0');
    render(2);
    act(() => vi.advanceTimersByTime(220));
    expect(host.textContent).toBe('2');
    render(null);
    await act(async () => { document.documentElement.dataset.motion = 'reduced'; });
    expect(host.childElementCount).toBe(0);
    render(3);
    render(null);
    expect(host.childElementCount).toBe(0);
  } finally {
    act(() => root.unmount());
    if (mode) document.documentElement.dataset.motion = mode;
    else delete document.documentElement.dataset.motion;
    if (original) Element.prototype.animate = original;
    else Reflect.deleteProperty(Element.prototype, 'animate');
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
