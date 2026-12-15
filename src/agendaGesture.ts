import type { PointerEvent as ReactPointerEvent } from 'react';

// Only the preview follows the pointer. Keep the actual targets in layout so
// crossing a row boundary cannot oscillate while its contents are sliding.
export function trackAgendaPointer(event: ReactPointerEvent<HTMLElement>, callbacks: {
  start: () => void;
  hover: (row: HTMLElement | null, y: number, commit: boolean) => void;
  cancel: () => void;
}) {
  if (event.button !== 0 || !event.isPrimary || (event.target as Element).closest('input, label, details')) return;
  const row = event.currentTarget;
  const origin = event.target as HTMLElement;
  if (!row.isConnected) return;
  if (event.pointerType === 'touch' && !origin.closest('.agenda-grip')) return;
  const { pointerId, clientX, clientY } = event;
  const box = row.getBoundingClientRect();
  const controller = new AbortController();
  const signal = controller.signal;
  let ghost: HTMLDivElement | undefined;
  let x = clientX, y = clientY, frame = 0;
  let speed = 0;
  let list: HTMLElement | null = null;
  const point = (commit = false) => {
    const hit = document.elementFromPoint(x, y);
    list = hit?.closest<HTMLElement>('.agenda-scroll') ?? null;
    callbacks.hover(hit?.closest<HTMLElement>('[data-agenda-target]') ?? null, y, commit);
    if (!list || commit) { speed = 0; return; }
    const rect = list.getBoundingClientRect();
    speed = Math.min(10, Math.max(0, (y - rect.bottom + 35) / 3.5))
      - Math.min(10, Math.max(0, (rect.top + 35 - y) / 3.5));
    if (speed && !frame) frame = requestAnimationFrame(scroll);
  };
  function scroll() {
    frame = 0;
    if (!list || !speed || !ghost) return;
    const top = list.scrollTop;
    list.scrollTop += speed;
    if (top !== list.scrollTop) point();
  }
  function move(e: PointerEvent) {
    if (pointerId !== e.pointerId) return;
    x = e.clientX;
    y = e.clientY;
    if (!ghost) {
      if (Math.hypot(x - clientX, y - clientY) < 5) return;
      callbacks.start();
      ghost = document.createElement('div');
      ghost.className = 'agenda-lift';
      ghost.setAttribute('aria-hidden', 'true');
      ghost.textContent = row.querySelector('.agenda-row-name span')?.textContent ?? '';
      const width = Math.min(246, box.width);
      ghost.style.width = width + 'px';
      ghost.style.left = ((clientX - box.left) * (1 - width / box.width)) + 'px';
      document.body.appendChild(ghost);
      row.dataset.lifting = 'true';
      row.setPointerCapture?.(pointerId);
    }
    const top = y >= 58 ? y - 52 : y + 12;
    ghost.style.transform = 'translate3d(' + (box.left + x - clientX) + 'px,' + top + 'px,0)';
    point();
  }
  function stop() {
    if (signal.aborted) return;
    controller.abort();
    cancelAnimationFrame(frame);
    if (ghost) {
      ghost.remove();
      delete row.dataset.lifting;
      if (row.hasPointerCapture?.(pointerId)) row.releasePointerCapture(pointerId);
      callbacks.cancel();
    }
  }
  function up(e: PointerEvent) {
    if (pointerId !== e.pointerId) return;
    if (ghost) {
      x = e.clientX;
      y = e.clientY;
      point(true);
      const consume = (click: MouseEvent) => {
        if (click.detail) { click.preventDefault(); click.stopPropagation(); }
      };
      window.addEventListener('click', consume, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener('click', consume, true), 0);
    }
    stop();
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape') stop();
  }
  window.addEventListener('pointermove', move, { signal });
  window.addEventListener('pointerup', up, { signal });
  window.addEventListener('pointercancel', stop, { signal });
  window.addEventListener('blur', stop, { signal });
  row.addEventListener('lostpointercapture', stop, { signal });
  window.addEventListener('keydown', key, { signal });
  row.addEventListener('dragstart', (e) => {
    e.preventDefault();
    e.stopPropagation();
  }, { signal });
  return stop;
}
