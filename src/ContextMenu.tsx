import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Clipboard, Copy, FileText, Scissors, SquareDashed } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import './contextMenu.css';

type Action = {
  name: string; icon?: LucideIcon; shortcut?: string; disabled?: boolean;
  run: () => void | Promise<void>;
};
type Menu = { keyboard: boolean; x: number; y: number; anchor: HTMLElement; actions: Action[]; host: HTMLElement };
type Field = HTMLInputElement | HTMLTextAreaElement;
const plain = (el: HTMLElement): el is Field => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;

function selected(el: HTMLElement) {
  if (plain(el)) return el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0);
  const selection = document.getSelection();
  return selection && el.contains(selection.anchorNode) && el.contains(selection.focusNode) ? selection.toString() : '';
}

// A delayed clipboard response must never overwrite a newer edit or another selection.
async function paste(el: HTMLElement) {
  const before = plain(el) ? el.value : el.textContent;
  const selection = document.getSelection();
  const start = plain(el) ? el.selectionStart : selection?.anchorOffset;
  const end = plain(el) ? el.selectionEnd : selection?.focusOffset;
  const anchor = selection?.anchorNode;
  const text = await navigator.clipboard.readText();
  if (!el.isConnected || document.activeElement !== el || (plain(el)
    ? el.readOnly || el.disabled || before !== el.value || el.selectionStart !== start || el.selectionEnd !== end
    : !el.isContentEditable || before !== el.textContent || selection?.anchorNode !== anchor ||
      selection?.anchorOffset !== start || selection?.focusOffset !== end)) return;
  if (!text) throw Error('empty');
  // Pass through existing course import, capture and rich editor paste handlers.
  const data = new DataTransfer();
  data.setData('text/plain', text);
  if (!el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))) return;
  if (!document.execCommand('insertText', false, text)) throw Error('paste');
}

function editing(el: HTMLElement): Action[] {
  if (plain(el) && el.disabled) return [];
  const readOnly = plain(el) ? el.readOnly : el.contentEditable === 'false';
  const selection = selected(el);
  const password = el instanceof HTMLInputElement && el.type === 'password';
  const commands: Action[] = [];
  const run = (cmd: 'cut' | 'copy') => {
    if (document.activeElement !== el || !selection || selected(el) !== selection || !document.execCommand(cmd)) throw Error(cmd);
  };
  if (!password && !readOnly) commands.push({ name: '剪切', icon: Scissors, shortcut: 'X', disabled: !selection, run: () => run('cut') });
  if (!password) commands.push({ name: '复制', icon: Copy, shortcut: 'C', disabled: !selection, run: () => run('copy') });
  if (!readOnly) commands.push({ name: '粘贴文字', icon: Clipboard, shortcut: 'V', run: () => paste(el) });
  commands.push({ name: '全选', icon: SquareDashed, shortcut: 'A',
    disabled: !(plain(el) ? el.value : el.textContent),
    run: () => {
      if (plain(el)) el.select();
      else document.getSelection()?.selectAllChildren(el);
    } });
  return commands;
}

function actionsFor(target: Element): Pick<Menu, 'anchor' | 'actions'> | undefined {
  const edit = target.closest<HTMLElement>('textarea, input:is(:not([type]),[type=text],[type=search],[type=password],[type=url],[type=tel]), [contenteditable=true], .tiptap[contenteditable=false]');
  if (edit) return { anchor: edit, actions: editing(edit) };
  const memo = target.closest<HTMLButtonElement>('button.memo-row:enabled');
  if (memo) {
    const actions: Action[] = [{ name: '打开备忘', icon: FileText, run: () => memo.click() }];
    const title = memo.querySelector('.row-title');
    if (title?.textContent && !memo.hasAttribute('data-masked')) {
      actions.push({ name: '复制标题', icon: Copy, run: () => {
        if (!memo.hasAttribute('data-masked')) return navigator.clipboard.writeText(title.textContent ?? '');
      } });
    }
    return { anchor: memo, actions };
  }
  const row = target.closest<HTMLElement>('.schedule-timed-row, .agenda-row');
  if (row) {
    const actions: Action[] = [];
    const title = row.querySelector<HTMLButtonElement>('.agenda-row-name:enabled');
    if (title) actions.push({ name: '打开原文', icon: FileText, run: () => title.click() });
    const buttons = row.querySelectorAll<HTMLButtonElement>(
      '.schedule-memo-actions button:enabled:not(.planner-drag), .schedule-event .schedule-source-button:enabled, .agenda-row-tools > button:enabled');
    for (const button of buttons) {
      const name = button.textContent?.trim() || button.title;
      if (!name || (button.draggable && !button.matches('.agenda-row-tools > button'))) continue;
      actions.push({ name, run: () => { if (button.isConnected) button.click(); } });
    }
    return { anchor: row, actions };
  }
}

export function ContextMenu() {
  const [menu, setMenu] = useState<Menu>();
  const [hint, setHint] = useState('');
  const popup = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function open(event: MouseEvent) {
      if (event.defaultPrevented) { setMenu(undefined); return; }
      event.preventDefault();
      setHint('');
      setMenu(undefined);
      if (!(event.target instanceof Element) || event.target.closest('[inert],.exit-dialog,.context-menu')) return;
      const items = actionsFor(event.target);
      if (!items?.actions.some(action => !action.disabled)) return;
      const { anchor, actions } = items;
      if (anchor.matches('input,textarea,[contenteditable=true]')) anchor.focus({ preventScroll: true });
      const rect = anchor.getBoundingClientRect();
      const keyboard = !event.clientX && !event.clientY;
      setMenu({ anchor, actions, keyboard, x: keyboard ? rect.left + 8 : event.clientX, y: keyboard ? rect.bottom : event.clientY,
        host: anchor.closest('dialog[open]') ?? document.body });
    }
    document.addEventListener('contextmenu', open);
    return () => document.removeEventListener('contextmenu', open);
  }, []);

  useEffect(() => {
    if (!hint) return;
    const timer = window.setTimeout(() => setHint(''), 2400);
    return () => window.clearTimeout(timer);
  }, [hint]);

  useLayoutEffect(() => {
    if (!menu) return;
    const node = popup.current!;
    const { anchor, x, y } = menu;
    node.showPopover?.();
    const box = node.getBoundingClientRect();
    const left = x + box.width + 6 > innerWidth ? x - box.width : x;
    const top = y + box.height + 6 > innerHeight ? y - box.height : y;
    node.style.left = Math.max(6, Math.min(left, innerWidth - box.width - 6)) + 'px';
    node.style.top = Math.max(6, Math.min(top, innerHeight - box.height - 6)) + 'px';
    // Keep the editor focused so the selection survives keyboard and pointer use.
    const first = node.querySelector<HTMLButtonElement>('button:enabled');
    if (first && menu.keyboard) first.dataset.active = 'true';
    const close = () => setMenu(undefined);
    const outside = (e: Event) => { if (!node.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const buttons = [...node.querySelectorAll<HTMLButtonElement>('button:enabled')];
      const index = buttons.findIndex(b => b.dataset.active);
      if (e.key === 'Tab') { close(); return; }
      if (!['Escape', 'Enter', ' ', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) { close(); return; }
      e.stopPropagation();
      e.preventDefault();
      if (e.key === 'Escape') { close(); return; }
      if (e.key === 'Enter' || e.key === ' ') {
        if (!e.repeat && index >= 0) buttons[index]?.click();
        return;
      }
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 :
        e.key === 'ArrowDown' ? (index + 1) % buttons.length : index <= 0 ? buttons.length - 1 : index - 1;
      for (const b of buttons) delete b.dataset.active;
      if (buttons[next]) {
        buttons[next].dataset.active = 'true';
        buttons[next].scrollIntoView?.({ block: 'nearest' });
      }
    };
    const observer = new MutationObserver(changes => {
      if (changes.some(change => change.target === anchor && change.attributeName === 'data-masked')) close();
      if (!anchor.isConnected || anchor.closest('[hidden],[inert]') || !node.isConnected ||
        (menu.host !== document.body && !menu.host.matches('dialog[open]')) ||
        (menu.host === document.body && document.querySelector('dialog[open]'))) close();
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open','hidden','inert','data-masked'] });
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', outside, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    document.addEventListener('visibilitychange', close);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', outside, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
      document.removeEventListener('visibilitychange', close);
      if (node.isConnected && node.hidePopover && node.matches(':popover-open')) node.hidePopover();
    };
  }, [menu]);

  if (!menu) return hint ? createPortal(<div className="context-hint" role="status">{hint}</div>,
    document.querySelector('dialog[open]') ?? document.body) : null;
  return createPortal(<div className="context-menu" popover="manual" role="menu" aria-label="快捷操作" ref={popup}
    onMouseDown={e => e.preventDefault()}
    onPointerMove={e => {
      const row = (e.target as Element).closest('button:enabled');
      for (const button of e.currentTarget.querySelectorAll('button[data-active]')) button.removeAttribute('data-active');
      if (row instanceof HTMLButtonElement) row.dataset.active = 'true';
    }}>
    {menu.actions.map(({ name, icon: Icon, shortcut, disabled, run }, i) =>
      <button type="button" role="menuitem" tabIndex={-1} key={i} disabled={disabled} onClick={async () => {
        setMenu(undefined);
        if (!menu.anchor.isConnected || menu.anchor.closest('[hidden],[inert]')) return;
        try {
          await run();
        } catch {
          setHint(shortcut ? '请按 Ctrl + ' + shortcut + ' 重试' : '操作未完成，请重试');
        }
      }}>
        {Icon && <Icon size={15} aria-hidden="true" />}<span>{name}</span>{shortcut && <kbd>Ctrl+{shortcut}</kbd>}
      </button>)}
  </div>, menu.host);
}
