import { useCallback, useEffect, useRef, useState, type PointerEvent, type KeyboardEvent } from 'react';
export function useViewport(width: number, height: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [view, setView] = useState({ x: 24, y: 24, scale: 1 });
  const initialized = useRef(false);
  const drag = useRef<{ x: number; y: number; left: number; top: number }>();
  const fit = useCallback(() => {
    const scale = Math.min((size.width - 48) / width, (size.height - 48) / height, 1);
    setView({ scale: Math.max(.02, scale), x: (size.width - width * scale) / 2, y: (size.height - height * scale) / 2 });
  }, [size.width, size.height, width, height]);
  useEffect(() => {
    const element = ref.current!;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(element); return () => observer.disconnect();
  }, []);
  useEffect(() => { if (!initialized.current && size.width > 0) { fit(); initialized.current = true; } }, [fit, size.width]);
  const zoom = useCallback((factor: number, x = size.width / 2, y = size.height / 2) => setView(current => {
    const scale = Math.max(.02, Math.min(4, current.scale * factor));
    return { scale, x: x - (x - current.x) * scale / current.scale, y: y - (y - current.y) * scale / current.scale };
  }), [size.width, size.height]);
  useEffect(() => {
    const element = ref.current!;
    const wheel = (event: WheelEvent) => { event.preventDefault(); const rect = element.getBoundingClientRect(); zoom(Math.exp(-event.deltaY * .0015), event.clientX - rect.left, event.clientY - rect.top); };
    element.addEventListener('wheel', wheel, { passive: false }); return () => element.removeEventListener('wheel', wheel);
  }, [zoom]);
  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || (event.target as Element).closest('[data-no-pan]')) return;
    drag.current = { x: event.clientX, y: event.clientY, left: view.x, top: view.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    const start = drag.current; setView(current => ({ ...current, x: start.left + event.clientX - start.x, y: start.top + event.clientY - start.y }));
  }
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      setView(current => ({ ...current, x: current.x + (event.key === 'ArrowLeft' ? 60 : event.key === 'ArrowRight' ? -60 : 0), y: current.y + (event.key === 'ArrowUp' ? 60 : event.key === 'ArrowDown' ? -60 : 0) }));
    }
  }
  return { ref, size, view, setView, zoom, fit, pan: { onPointerDown: pointerDown, onPointerMove: pointerMove, onPointerUp: () => { drag.current = undefined; }, onPointerCancel: () => { drag.current = undefined; }, onKeyDown: keyDown } };
}
