import { newRequestId } from '../api/requestId';
import { useMemo, useRef, useState, type PointerEvent } from 'react';
import { Crosshair, MapPin as PinIcon, Minus, Plus, X, EyeOff, Palette, Pencil, Trash2 } from 'lucide-react';
import { campaignsApi } from './api';
import { useViewport } from './useViewport';
import { AppearanceDialog, CampaignIcon, appearanceStyle } from './Appearance';
import ContextMenu, { menuPosition, type MenuPosition } from './ContextMenu';
import type { CampaignFile, FileSummary, MapPin } from './types';
import { fogSide } from './appearanceCatalog.json';

export default function MapCanvas({ file, files, scope, editing, editable, onEdit, onChange, onNavigate, onFog }: {
  file: CampaignFile; files: FileSummary[]; scope: string; editing: boolean; editable: boolean; onEdit: () => void; onChange: (pins: MapPin[]) => void; onNavigate: (id: string) => void;
  onFog?: (fog: number[]) => void;
}) {
  const width = file.width || 1, height = file.height || 1;
  const { ref, size, view, zoom, fit, pan } = useViewport(width, height);
  const [selected, setSelected] = useState<string>();
  const [placing, setPlacing] = useState(false);
  const [fogMode, setFogMode] = useState(false);
  const fog = new Set(file.content.fog);
  const masked = !editable && fog.size > 0;
  const painting = editable && editing && fogMode && !placing;
  const cells = Array.from({ length: fogSide ** 2 }, (_, index) => index);
  const [tileFailed, setTileFailed] = useState(false);
  const [appearance, setAppearance] = useState<string>();
  const [menu, setMenu] = useState<{ position: MenuPosition; pinId?: string; point?: { x: number; y: number } }>();
  const drag = useRef<{ id: string; clientX: number; clientY: number; x: number; y: number; scale: number; moved: boolean }>();
  const skipClick = useRef(false);
  const pins = file.content.pins || [];
  const active = pins.find(pin => pin.id === selected);
  const decorated = pins.find(pin => pin.id === appearance);
  const contextPin = pins.find(pin => pin.id === menu?.pinId);
  function update(id: string, patch: Partial<MapPin>) { onChange(pins.map(pin => pin.id === id ? { ...pin, ...patch } : pin)); }
  function add(x: number, y: number) {
    if (!editable || pins.length >= 500) return;
    const pin: MapPin = { id: newRequestId(), x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)), name: 'Новое место', icon: 'pin', color: 'sand', text: '', target: null, hidden: false };
    onEdit(); onChange([...pins, pin]); setSelected(pin.id); setPlacing(false);
  }
  function decorate(id: string) { onEdit(); setSelected(id); setAppearance(id); }
  function remove(id: string) { onEdit(); onChange(pins.filter(pin => pin.id !== id)); if (selected === id) setSelected(undefined); }
  function startDrag(event: PointerEvent<HTMLButtonElement>, pin: MapPin) {
    event.stopPropagation();
    if (!editable || event.button !== 0) return;
    event.preventDefault(); event.currentTarget.focus({ preventScroll: true });
    drag.current = { id: pin.id, clientX: event.clientX, clientY: event.clientY, x: pin.x, y: pin.y, scale: view.scale, moved: false };
    skipClick.current = false; event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveDrag(event: PointerEvent<HTMLButtonElement>) {
    const start = drag.current; if (!start) return;
    const dx = event.clientX - start.clientX, dy = event.clientY - start.clientY;
    if (!start.moved && Math.hypot(dx, dy) < 4) return;
    start.moved = true;
    update(start.id, { x: Math.max(0, Math.min(1, start.x + dx / start.scale / width)), y: Math.max(0, Math.min(1, start.y + dy / start.scale / height)) });
  }
  const tiles = useMemo(() => {
    const maximum = Math.ceil(Math.log2(Math.max(width, height)));
    const level = Math.max(0, Math.min(maximum, Math.ceil(maximum + Math.log2(view.scale * Math.min(window.devicePixelRatio || 1, 2)))));
    const factor = 2 ** (level - maximum), step = 512 / factor;
    const left = Math.max(0, Math.floor(-view.x / view.scale / step)), top = Math.max(0, Math.floor(-view.y / view.scale / step));
    const right = Math.min(Math.ceil(width / step) - 1, Math.floor((size.width - view.x) / view.scale / step));
    const bottom = Math.min(Math.ceil(height / step) - 1, Math.floor((size.height - view.y) / view.scale / step));
    const result = [];
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) result.push({ level, x, y, left: x * step, top: y * step, width: Math.min(step, width - x * step), height: Math.min(step, height - y * step) });
    return result;
  }, [width, height, view, size]);
  return <div className="campaign-visual">
    <div className="campaign-canvas-toolbar"><span>{file.width} × {file.height}</span><button onClick={() => zoom(.8)} aria-label="Уменьшить карту"><Minus size={16} /></button><span>{Math.round(view.scale * 100)}%</span><button onClick={() => zoom(1.25)} aria-label="Увеличить карту"><Plus size={16} /></button><button onClick={fit}><Crosshair size={16} />Вписать</button>
      {editable && <><button aria-pressed={placing} className={placing ? 'is-active' : ''} onClick={() => { onEdit(); setPlacing(!placing); }}><PinIcon size={16} />Поставить пин</button><button onClick={() => add(.5, .5)}>Пин в центре</button></>}
      {editable && onFog && <><button aria-pressed={painting} className={painting ? 'is-active' : ''}
        onClick={() => { onEdit(); setPlacing(false); setFogMode(!painting); }}><EyeOff size={16} />Туман войны · {fog.size}</button>
        {painting && <><button onClick={() => onFog(cells)}>Скрыть всё</button>
          <button onClick={() => onFog([])}>Открыть всё</button></>}</>}
    </div>
    {painting && <p className="campaign-hint">Нажмите на участок карты, чтобы скрыть или открыть его вместе с пинами. Сохраните изменения для игроков.</p>}
    {editable && <p className="campaign-canvas-help">Пины можно перетаскивать мышью. Правая кнопка — действия с картой или пином. Стрелки клавиатуры — перемещение пина.</p>}
    {placing && <p className="campaign-hint" role="status">Нажмите на место на карте. С клавиатуры используйте «Пин в центре» и координаты.</p>}
    {tileFailed && <p className="campaign-hint" role="alert">Не все тайлы загрузились. Показан обзор карты; обновите страницу, чтобы повторить загрузку.</p>}
    <div className="campaign-map-layout">
      <div className={`campaign-canvas ${placing ? 'is-placing' : ''}`} ref={ref} {...(!placing ? pan : {})} tabIndex={0} aria-label="Карта. Колесо меняет масштаб, перетаскивание перемещает карту."
        onContextMenu={event => { const rect = event.currentTarget.getBoundingClientRect(); const position = menuPosition(event); setMenu({ position, point: { x: (position.x - rect.left - view.x) / view.scale / width, y: (position.y - rect.top - view.y) / view.scale / height } }); }}
        onClick={event => { if (!placing || !editable) return; const rect = event.currentTarget.getBoundingClientRect(); add((event.clientX - rect.left - view.x) / view.scale / width, (event.clientY - rect.top - view.y) / view.scale / height); }}>
        <div className="campaign-map-world" style={{ width, height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
          <img className="campaign-map-overview" key={file.revision} src={campaignsApi.media(scope, file.id, true) + '&v=' + file.revision} alt={file.name} draggable={false} />
          {!masked && tiles.map(tile => <img key={`${tile.level}-${tile.x}-${tile.y}`} className="campaign-map-tile" alt="" draggable={false} onError={() => setTileFailed(true)} src={campaignsApi.tile(scope, file.id, tile.level, tile.x, tile.y)} style={{ left: tile.left, top: tile.top, width: tile.width, height: tile.height }} />)}
          {editable && (painting || fog.size > 0) && <div className="campaign-map-fog"
            style={{ gridTemplateColumns: `repeat(${fogSide}, 1fr)`, gridTemplateRows: `repeat(${fogSide}, 1fr)` }}>
            {cells.map(index => painting ? <button data-no-pan key={index} aria-pressed={fog.has(index)}
              aria-label={`Участок ${Math.floor(index / fogSide) + 1}, ${index % fogSide + 1}`}
              onClick={() => onFog?.(fog.has(index) ? [...fog].filter(value => value !== index) : [...fog, index])} />
              : <span key={index} className={fog.has(index) ? 'covered' : ''} />)}
          </div>}
        </div>
        {!painting && pins.map(pin => <button type="button" key={pin.id} data-no-pan className={`campaign-map-pin ${selected === pin.id ? 'is-active' : ''}`} style={{ ...appearanceStyle(pin.color), left: view.x + pin.x * width * view.scale, top: view.y + pin.y * height * view.scale }} aria-label={`Пин: ${pin.name}${pin.hidden ? ', скрыт' : ''}`}
          onPointerDown={event => startDrag(event, pin)} onPointerMove={moveDrag} onPointerUp={() => { skipClick.current = !!drag.current?.moved; if (drag.current?.moved) onEdit(); drag.current = undefined; }} onPointerCancel={() => { const start = drag.current; if (start?.moved) update(start.id, { x: start.x, y: start.y }); drag.current = undefined; skipClick.current = true; }}
          onKeyDown={event => { if (!editable || !event.key.startsWith('Arrow')) return; event.preventDefault(); event.stopPropagation(); const step = event.shiftKey ? .025 : .005; onEdit(); update(pin.id, { x: Math.max(0, Math.min(1, pin.x + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0))), y: Math.max(0, Math.min(1, pin.y + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0))) }); }}
          onContextMenu={event => setMenu({ position: menuPosition(event), pinId: pin.id })} onClick={event => { event.stopPropagation(); if (skipClick.current) { skipClick.current = false; return; } setSelected(pin.id); }}><CampaignIcon name={pin.icon} fallback={PinIcon} size={18} />{pin.hidden && <span className="campaign-pin-hidden"><EyeOff size={9} /></span>}</button>)}
      </div>
      {active && <aside className="campaign-inspector"><header><strong>{editing ? 'Пин на карте' : active.name}</strong><button aria-label="Закрыть пин" onClick={() => setSelected(undefined)}><X size={16} /></button></header>
        {editing && editable ? <><label>Название<input value={active.name} maxLength={200} onChange={event => update(active.id, { name: event.target.value })} /></label><label>Описание<textarea value={active.text} onChange={event => update(active.id, { text: event.target.value })} rows={4} /></label>
          <button onClick={() => decorate(active.id)}><CampaignIcon name={active.icon} fallback={PinIcon} />Иконка и цвет</button>
          <label>Ссылка на файл<select value={active.target || ''} onChange={event => update(active.id, { target: event.target.value || null })}><option value="">Без ссылки</option>{files.filter(other => other.kind !== 'folder' && other.id !== file.id).map(other => <option key={other.id} value={other.id}>{other.name}</option>)}</select></label>
          <div className="campaign-coordinate-fields">{(['x', 'y'] as const).map(axis => <label key={axis}>{axis.toUpperCase()}, %<input type="number" min={0} max={100} step={.1} value={Math.round(active[axis] * 1000) / 10} onChange={event => update(active.id, { [axis]: Math.max(0, Math.min(100, Number(event.target.value))) / 100 })} /></label>)}</div>
          <label className="campaign-check"><input type="checkbox" checked={active.hidden} onChange={event => update(active.id, { hidden: event.target.checked })} />Скрытый пин</label><button className="campaign-danger" onClick={() => remove(active.id)}>Удалить пин</button></> : <><p className="campaign-prewrap">{active.text || 'У этого места пока нет описания.'}</p>{active.hidden && <small><EyeOff size={14} /> Скрыт от игроков</small>}{active.target && <button onClick={() => onNavigate(active.target!)}>Открыть связанный файл →</button>}{editable && <button onClick={onEdit}><Pencil size={15} />Изменить пин</button>}</>}
      </aside>}
    </div>
    <details className="campaign-pin-index"><summary>Места на карте · {pins.length}</summary><div>{pins.map(pin => <button key={pin.id} onClick={() => setSelected(pin.id)}><CampaignIcon name={pin.icon} fallback={PinIcon} size={14} />{pin.name}{pin.hidden && <EyeOff size={13} />}</button>)}</div></details>
    {menu && <ContextMenu position={menu.position} label={contextPin ? contextPin.name : 'Карта'} onClose={() => setMenu(undefined)} actions={contextPin ? [
      ...(contextPin.target ? [{ label: 'Открыть связанный файл', run: () => onNavigate(contextPin.target!) }] : []),
      ...(editable ? [{ label: 'Редактировать пин', icon: <Pencil size={16} />, run: () => { onEdit(); setSelected(contextPin.id); } }, { label: 'Изменить иконку', icon: <CampaignIcon name={contextPin.icon} fallback={PinIcon} />, run: () => decorate(contextPin.id) }, { label: 'Изменить цвет', icon: <Palette size={16} />, run: () => decorate(contextPin.id) }, { label: 'Удалить пин', icon: <Trash2 size={16} />, danger: true, run: () => remove(contextPin.id) }] : [{ label: 'Показать описание', run: () => setSelected(contextPin.id) }]),
    ] : [...(editable ? [{ label: 'Добавить пин здесь', icon: <PinIcon size={16} />, run: () => add(menu.point!.x, menu.point!.y), disabled: pins.length >= 500 }] : []), { label: 'Вписать карту', icon: <Crosshair size={16} />, run: fit }]} />}
    {decorated && <AppearanceDialog title="Оформление пина" icon={decorated.icon} color={decorated.color} onIcon={icon => update(decorated.id, { icon })} onColor={color => update(decorated.id, { color })} onClose={() => setAppearance(undefined)} />}
  </div>;
}
