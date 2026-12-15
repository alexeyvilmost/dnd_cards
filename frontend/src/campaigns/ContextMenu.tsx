import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface MenuPosition { x: number; y: number; trigger: HTMLElement }
export interface MenuAction { label: string; icon?: ReactNode; run: () => void; disabled?: boolean; danger?: boolean }
export function menuPosition(event: MouseEvent<HTMLElement>): MenuPosition {
  event.preventDefault(); event.stopPropagation();
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: event.clientX || rect.left + Math.min(30, rect.width / 2), y: event.clientY || rect.top + Math.min(30, rect.height / 2), trigger: event.currentTarget };
}
export default function ContextMenu({ position, label, actions, onClose }: { position: MenuPosition; label: string; actions: MenuAction[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = onClose;
  const [point, setPoint] = useState({ x: position.x, y: position.y });
  useLayoutEffect(() => {
    const element = ref.current!;
    const rect = element.getBoundingClientRect();
    setPoint({ x: Math.max(8, Math.min(position.x, window.innerWidth - rect.width - 8)), y: Math.max(8, Math.min(position.y, window.innerHeight - rect.height - 8)) });
    element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    const outside = (event: Event) => { if (!element.contains(event.target as Node)) close.current(); };
    const dismiss = () => close.current();
    window.addEventListener('pointerdown', outside, true); window.addEventListener('scroll', outside, true); window.addEventListener('resize', dismiss);
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('scroll', outside, true); window.removeEventListener('resize', dismiss); };
  }, [position]);
  return createPortal(<div ref={ref} role="menu" aria-label={label} className="campaign-context-menu" style={{ left: point.x, top: point.y }} onContextMenu={event => event.preventDefault()} onKeyDown={event => {
    const buttons = Array.from(ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length : event.key === 'ArrowUp' ? (index + buttons.length - 1) % buttons.length : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : null;
    if (next !== null) { event.preventDefault(); buttons[next]?.focus(); }
    if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); onClose(); position.trigger.focus({ preventScroll: true }); }
  }}><div className="campaign-context-caption">{label}</div>{actions.map(action => <button role="menuitem" type="button" key={action.label} disabled={action.disabled} className={action.danger ? 'campaign-danger' : ''} onClick={() => { onClose(); action.run(); }}>{action.icon}<span>{action.label}</span></button>)}</div>, document.body);
}
