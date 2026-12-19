import { useSurface } from './useSurface';
import { Check, ChevronsUpDown } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type SelectHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';

type Menu = { items: { name: string; disabled: boolean }[]; container: HTMLElement };

function positionList(button: HTMLButtonElement, panel: HTMLDivElement) {
  const box = button.getBoundingClientRect();
  const under = window.innerHeight - box.bottom - 12;
  const above = under < Math.min(panel.childElementCount * 34 + 12, 286) && under < box.top - 12;
  const maxHeight = Math.max(38, Math.min(286, above ? box.top - 12 : under));
  const width = Math.min(window.innerWidth - 16, Math.max(box.width, 172, Math.min(360, Math.max(0, ...Array.from(panel.querySelectorAll<HTMLElement>('[role=option] span'), (el) => el.scrollWidth + 54)))));
  const left = Math.max(8, Math.min(box.right - width, window.innerWidth - width - 8));
  const height = Math.min(maxHeight, panel.childElementCount * 34 + 12);
  const top = Math.max(6, Math.min(window.innerHeight - height - 6, above ? box.top - 5 - height : box.bottom + 5));
  panel.style.transformOrigin = Math.max(0, Math.min(width, box.left + box.width / 2 - left)) + 'px ' + (above ? 'bottom' : 'top');
  Object.assign(panel.style, { width: width + 'px', maxHeight: maxHeight + 'px', left: left + 'px', top: top + 'px' });
}

export function Choice({ children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  const field = useRef<HTMLSelectElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [menu, setMenu] = useState<Menu | null>(null);
  const { shown, surface, dismissNow } = useSurface(menu, !props.disabled);
  const [cursor, setCursor] = useState(0);
  const search = useRef({ text: '', time: 0 });
  useLayoutEffect(() => {
    const select = field.current;
    setTitle(select?.selectedOptions[0]?.text ?? '请选择');
    const label = select?.closest('label');
    setName(label?.firstChild?.nodeType === Node.TEXT_NODE ? label.firstChild.textContent?.trim() ?? '' : '');
  }, [children, props.value]);

  function show(edge?: string) {
    const select = field.current;
    const button = trigger.current;
    if (!button || !select || button.matches(':disabled')) return;
    const items = Array.from(select.options, (item) => ({ name: item.text, disabled: item.disabled }));
    const first = items.findIndex(item => !item.disabled);
    if (first < 0) return;
    search.current.text = '';
    setMenu({ items, container: button.closest('dialog') ?? document.body });
    let last = items.length - 1;
    while (items[last].disabled) last--;
    setCursor(edge === 'Home' ? first : edge === 'End' ? last :
      select.selectedIndex >= 0 && !items[select.selectedIndex].disabled ? select.selectedIndex : first);
  }

  const close = () => setMenu(null);
  function choose(index: number) {
    const select = field.current;
    if (!select || select.matches(':disabled') || !menu || !menu.items[index] || menu.items[index].disabled) return;
    if (select.options[index]?.text !== menu.items[index].name) { close(); return; }
    if (select.selectedIndex !== index) {
      select.selectedIndex = index;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    close();
    trigger.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!shown) return;
    function immediately() { dismissNow(); close(); }
    function outside(event: Event) {
      if (!list.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) close();
    }
    const dialog = trigger.current?.closest('dialog');
    const fieldNode = field.current;
    const observer = new MutationObserver(immediately);
    if (fieldNode) observer.observe(fieldNode, {
      subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'value', 'label'],
    });
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    document.addEventListener('scroll', outside, true);
    function visibility() { if (document.hidden) immediately(); }
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('blur', immediately);
    dialog?.addEventListener('close', immediately);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      document.removeEventListener('scroll', outside, true);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('blur', immediately);
      observer.disconnect();
      dialog?.removeEventListener('close', immediately);
    };
  }, [shown, dismissNow]);
  useLayoutEffect(() => {
    const panel = list.current;
    const button = trigger.current;
    if (!menu || !panel || !button) return;
    // Keep the list in the top layer even while its containing dialog animates.
    if (panel.showPopover && !panel.matches(':popover-open')) panel.showPopover();
    const position = () => positionList(button, panel);
    position();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(position) : null;
    observer?.observe(menu.container);
    observer?.observe(button);
    window.addEventListener('resize', position);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', position);
    };
  }, [menu]);
  useLayoutEffect(() => {
    const panel = list.current;
    if (!menu || !panel) return;
    const row = panel.children[cursor] as HTMLElement | undefined;
    if (!row) return;
    const bottom = row.offsetTop + row.offsetHeight + 6;
    if (row.offsetTop < panel.scrollTop + 6) panel.scrollTop = row.offsetTop - 6;
    else if (bottom > panel.scrollTop + panel.clientHeight) panel.scrollTop = bottom - panel.clientHeight;
  }, [cursor, menu]);

  return <span className="choice">
    <button type="button" ref={trigger} className="choice-button" role="combobox" aria-haspopup="listbox"
      aria-label={props['aria-label'] ?? (name ? name + '，' + title : title)}
      aria-expanded={!!menu} aria-controls={menu ? id : undefined}
      aria-activedescendant={menu ? id + '-' + cursor : undefined} disabled={props.disabled}
      title={title} onClick={() => menu ? close() : show()} onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.repeat && ['Enter', ' '].includes(e.key)) { e.preventDefault(); return; }
        if (e.key === 'Tab') { close(); return; }
        if (e.key === 'Escape' && menu) { e.preventDefault(); e.stopPropagation(); close(); return; }
        if (menu && !e.altKey && !e.ctrlKey && !e.metaKey && e.key.length === 1 && e.key !== ' ') {
          e.preventDefault();
          const now = performance.now();
          const key = e.key.toLocaleLowerCase();
          const prior = now - search.current.time < 650 ? search.current.text : '';
          const text = prior === key ? key : prior + key;
          search.current = {text, time: now};
          const offset = text.length > 1 ? 0 : 1;
          for (let i = 0; i < menu.items.length; i++) {
            const index = (cursor + i + offset) % menu.items.length;
            const item = menu.items[index];
            if (!item.disabled && item.name.toLocaleLowerCase().startsWith(text)) {
              setCursor(index);
              break;
            }
          }
          return;
        }
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', ' '].includes(e.key)) return;
        e.preventDefault();
        if (!menu) { show(e.key); return; }
        if (e.key === 'Enter' || e.key === ' ') { choose(cursor); return; }
        const delta = e.key === 'ArrowUp' || e.key === 'End' ? -1 : 1;
        let next = e.key === 'Home' ? -1 : e.key === 'End' ? menu.items.length : cursor;
        for (let i = 0; i < menu.items.length; i++) {
          next = (next + delta + menu.items.length) % menu.items.length;
          if (!menu.items[next].disabled) { setCursor(next); break; }
        }
      }}>
      <span>{title}</span><ChevronsUpDown size={15} />
    </button>
    <select {...props} hidden aria-hidden="true" tabIndex={-1} ref={field}>{children}</select>
    {shown && createPortal(<div {...surface} role="listbox" popover="manual" id={id} ref={list} className="choice-list"
      onPointerDown={(e) => e.preventDefault()} onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}>
      {shown.items.map(({ name, disabled }, index) => <div key={index} role="option" aria-disabled={disabled}
        aria-selected={index === field.current?.selectedIndex} data-active={index === cursor} id={id + '-' + index}
        title={name} onPointerMove={() => { if (!disabled) setCursor(index); }} onClick={() => choose(index)}>
        <span>{name}</span>{index === field.current?.selectedIndex && <Check size={15} />}
      </div>)}
    </div>, shown.container)}
  </span>;
}
