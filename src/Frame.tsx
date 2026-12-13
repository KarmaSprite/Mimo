import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Minus, Square, X } from 'lucide-react';
import { useEffect, useState } from 'react';

export function Frame() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    let live = true;
    const frame = getCurrentWindow();
    const sync = () => void frame.isMaximized().then((value) => { if (live) setMaximized(value); }).catch(() => undefined);
    sync();
    globalThis.addEventListener('resize', sync);
    return () => { live = false; globalThis.removeEventListener('resize', sync); };
  }, []);
  const window = getCurrentWindow();
  return <div className="window-frame" data-tauri-drag-region>
    <div className="window-frame-drag" data-tauri-drag-region />
    <div className="window-frame-actions">
      <button type="button" aria-label="最小化" title="最小化" onClick={() => void window.minimize()}><Minus size={15} /></button>
      <button type="button" aria-label={maximized ? '还原' : '最大化'} title={maximized ? '还原' : '最大化'} onClick={() => void window.toggleMaximize()}><Square size={13} /></button>
      <button type="button" aria-label="关闭窗口" title="关闭窗口" onClick={() => void invoke('hide_window')}><X size={17} /></button>
    </div>
  </div>;
}
