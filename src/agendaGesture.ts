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
  const width = Math.max(1, Math.min(246, box.width, window.innerWidth - 16));
  const grab = (clientX - box.left) * width / Math.max(box.width, 1);
  let ghostHeight = 0;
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
    if (!row.isConnected || document.hidden) { stop(); return; }
    if (!ghost) {
      if (Math.hypot(x - clientX, y - clientY) < 5) return;
      callbacks.start();
      ghost = document.createElement('div');
      ghost.className = 'agenda-lift';
      ghost.setAttribute('aria-hidden', 'true');
      ghost.textContent = row.querySelector('.agenda-row-name span')?.textContent ?? '';
      ghost.style.width = width + 'px';
      ghost.style.left = '0';
      document.body.appendChild(ghost);
      ghostHeight = ghost.offsetHeight;
      row.dataset.lifting = 'true';
      row.setPointerCapture?.(pointerId);
    }
    const top = Math.max(8, Math.min(window.innerHeight - ghostHeight - 8,
      y >= ghostHeight + 20 ? y - ghostHeight - 12 : y + 12));
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, x - grab));
    ghost.style.transform = 'translate3d(' + left + 'px,' + top + 'px,0)';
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
      if (row.isConnected && !document.hidden) point(true);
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
  window.addEventListener('pointercancel', (e) => { if (e.pointerId === pointerId) stop(); }, { signal });
  document.addEventListener('visibilitychange', stop, { signal });
  window.addEventListener('resize', stop, { signal });
  window.addEventListener('blur', stop, { signal });
  row.addEventListener('lostpointercapture', stop, { signal });
  window.addEventListener('keydown', key, { signal });
  row.addEventListener('dragstart', (e) => {
    e.preventDefault();
    e.stopPropagation();
  }, { signal });
  return stop;
}

// Animate only the contents. The hit area must already be at its saved position.
export function settleAgendaRow(host: HTMLElement | null, id: string, start: DOMRect) {
  const row = [...(host?.querySelectorAll<HTMLElement>('[data-memo-id]') ?? [])]
    .find((item) => item.dataset.memoId === id);
  const line = row?.querySelector<HTMLElement>('.agenda-row-line');
  if (!line?.animate || document.hidden || document.documentElement.dataset.motion === 'reduced'
    || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const end = line.getBoundingClientRect();
  const dx = start.left - end.left, dy = start.top - end.top;
  // A long cross-column translation would be clipped by the destination list.
  const scale = Math.min(1, 24 / Math.max(1, Math.hypot(dx, dy)));
  line.animate([
    { transform: 'translate(' + dx * scale + 'px,' + dy * scale + 'px) scale(.985)', opacity: .55 },
    { transform: 'none', opacity: 1 },
  ], { duration: 215, easing: 'cubic-bezier(.2,.75,.24,1)' });
}
