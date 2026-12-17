import { useLayoutEffect, useRef, useState } from 'react';
import './exitDialog.css';

export function ExitDialog({ sources, decide }: {
  sources: number; decide: (discard: boolean) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const locked = useRef(false);
  const [failed, warn] = useState(false);

  useLayoutEffect(() => {
    const node = dialog.current!;
    const anchor = document.activeElement;
    if (node.showModal) node.showModal();
    else node.setAttribute('open', '');
    cancel.current?.focus({ preventScroll: true });
    return () => {
      node.close?.();
      if (anchor instanceof HTMLElement && anchor.isConnected) anchor.focus({ preventScroll: true });
    };
  }, []);

  function choose(discard: boolean) {
    if (locked.current) return;
    locked.current = true;
    void decide(discard).catch(() => {
      locked.current = false;
      warn(true);
      cancel.current?.focus();
    });
  }

  const message = sources === 3 ? '主窗口和悬浮窗都有未保存的草稿。' :
    sources === 2 ? '悬浮窗里还有未保存的草稿。' : '';
  return <dialog ref={dialog} className="exit-dialog" role="alertdialog" aria-modal="true"
    aria-labelledby="exit-title" aria-describedby="exit-detail"
    onCancel={event => { event.preventDefault(); choose(false); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (event.key === 'Escape') { event.preventDefault(); choose(false); }
      if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
    }}>
    <span className="brand-mark" aria-hidden="true" />
    <h2 id="exit-title">放弃草稿并退出 Mimo？</h2>
    <p id="exit-detail">{message}退出后，未保存的文字和图片将无法找回。</p>
    {failed && <p role="alert">退出失败，草稿仍在。请稍后重试。</p>}
    <div>
      <button type="button" ref={cancel} onClick={() => choose(false)}>暂不退出</button>
      <button type="button" onClick={() => choose(true)}>放弃并退出</button>
    </div>
  </dialog>;
}
