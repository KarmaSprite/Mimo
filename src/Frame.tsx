import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Copy, Minus, Square, X } from 'lucide-react';
import { useEffect, useState } from 'react';

export function Frame() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const frame = getCurrentWindow();
    let revision = 0;
    let queued = 0;
    function sync() {
      revision += 1;
      if (document.hidden) {
        globalThis.cancelAnimationFrame(queued);
        queued = 0;
      } else if (!queued) {
        queued = globalThis.requestAnimationFrame(() => {
          queued = 0;
          const ticket = revision;
          void frame.isMaximized().then(value => {
            if (ticket === revision && !document.hidden) setMaximized(value);
          }).catch(() => undefined);
        });
      }
    }
    sync();
    document.addEventListener('visibilitychange', sync);
    globalThis.addEventListener('resize', sync);
    return () => {
      revision += 1;
      globalThis.cancelAnimationFrame(queued);
      globalThis.removeEventListener('resize', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  const window = getCurrentWindow();
  return <div className="window-frame" data-tauri-drag-region>
    <div className="window-frame-drag" data-tauri-drag-region />
    <div className="window-frame-actions">
      <button type="button" aria-label="最小化" title="最小化" onClick={() => void window.minimize()}><Minus size={15} /></button>
      <button type="button" aria-label={maximized ? '还原' : '最大化'} title={maximized ? '还原' : '最大化'} onClick={() => void window.toggleMaximize()}>
        {maximized ? <Copy aria-hidden size={14} /> : <Square aria-hidden size={13} />}
      </button>
      <button type="button" aria-label="关闭窗口" title="关闭窗口" onClick={() => void invoke('hide_window')}><X size={17} /></button>
    </div>
  </div>;
}
