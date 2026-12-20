import { newRequestId } from '../api/requestId';
import { useRef, useState, type PointerEvent } from 'react';
import { ArrowUpRight, Crosshair, ImagePlus, Link2, MapPin, Minus, Palette, Pencil, Plus, Trash2, X } from 'lucide-react';
import { campaignsApi } from './api';
import { useViewport } from './useViewport';
import type { BoardNode, CampaignFile, FileContent, FileSummary } from './types';
import { AppearanceDialog, CampaignIcon, appearanceStyle } from './Appearance';
import ContextMenu, { menuPosition, type MenuPosition } from './ContextMenu';
import BoardImagePicker from './BoardImagePicker';

export default function BoardCanvas({ file, files, scope, editing, editable, onEdit, onFilesChanged, onChange, onNavigate }: {
  file: CampaignFile; files: FileSummary[]; scope: string; editing: boolean; editable: boolean; onEdit: () => void; onFilesChanged: () => Promise<unknown>; onChange: (content: FileContent) => void; onNavigate: (id: string) => void;
}) {
  const nodes = file.content.nodes || [], edges = file.content.edges || [];
  const bounds = { width: Math.max(1000, ...nodes.map(node => node.x + 300)), height: Math.max(480, ...nodes.map(node => node.y + 340)) };
  const { ref, view, zoom, fit, pan } = useViewport(bounds.width, bounds.height);
  const [selected, setSelected] = useState<string>();
  const [connectTo, setConnectTo] = useState('');
  const [label, setLabel] = useState('');
  const [arrow, setArrow] = useState(true);
  const [menu, setMenu] = useState<{ position: MenuPosition; nodeId?: string; point?: { x: number; y: number } }>();
  const [appearance, setAppearance] = useState<string>();
  const [imagePicker, setImagePicker] = useState<{ nodeId?: string; x: number; y: number }>();
  const [connecting, setConnecting] = useState<{ from?: string; arrow: boolean }>();
  const drag = useRef<{ id: string; x: number; y: number; left: number; top: number }>();
  const active = nodes.find(node => node.id === selected);
  const contextNode = nodes.find(node => node.id === menu?.nodeId);
  const decorated = nodes.find(node => node.id === appearance);
  function defaultPoint() { return { x: Math.max(0, Math.min(20000, (100 - view.x) / view.scale)), y: Math.max(0, Math.min(20000, (100 - view.y) / view.scale)) }; }
  function add(kind: 'card' | 'pin', point = defaultPoint(), image?: FileSummary) {
    if (!editable || nodes.length >= 300) return;
    const node: BoardNode = { id: newRequestId(), kind, ...point, name: image?.name || (kind === 'pin' ? 'Новый пин' : 'Новая карточка'), text: '', icon: kind === 'pin' ? 'pin' : null, color: 'sand', image: image?.id || null, target: null, hidden: false };
    onEdit(); onChange({ nodes: [...nodes, node], edges }); setSelected(node.id);
  }
  function remove(id: string) { onEdit(); onChange({ nodes: nodes.filter(node => node.id !== id), edges: edges.filter(edge => edge.from !== id && edge.to !== id) }); setSelected(undefined); }
  function decorate(id: string) { onEdit(); setSelected(id); setAppearance(id); }
  function beginConnection(arrow: boolean, from?: string) { onEdit(); setSelected(undefined); setConnecting({ from, arrow }); }
  function connect(id: string) {
    if (!connecting || edges.length >= 600) return;
    if (!connecting.from) setConnecting({ ...connecting, from: id });
    else if (connecting.from !== id) { onChange({ nodes, edges: [...edges, { id: newRequestId(), from: connecting.from, to: id, arrow: connecting.arrow, label: '' }] }); setConnecting(undefined); }
  }
  function update(id: string, patch: Partial<BoardNode>) { onChange({ nodes: nodes.map(node => node.id === id ? { ...node, ...patch } : node), edges }); }
  function down(event: PointerEvent<HTMLDivElement>, node: BoardNode) {
    event.stopPropagation();
    // Opening a link must not first resize the canvas by selecting its card.
    if (event.button !== 0 || connecting || (event.target as Element).closest('button')) return;
    setSelected(node.id);
    if (!editing) return;
    drag.current = { id: node.id, x: event.clientX, y: event.clientY, left: node.x, top: node.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    const start = drag.current;
    update(start.id, { x: Math.max(0, Math.min(20000, start.left + (event.clientX - start.x) / view.scale)), y: Math.max(0, Math.min(20000, start.top + (event.clientY - start.y) / view.scale)) });
  }
  return <div className="campaign-visual">
    <div className="campaign-canvas-toolbar"><button onClick={() => zoom(.8)} aria-label="Уменьшить доску"><Minus size={16} /></button><span>{Math.round(view.scale * 100)}%</span><button onClick={() => zoom(1.25)} aria-label="Увеличить доску"><Plus size={16} /></button><button onClick={fit}><Crosshair size={16} />Вписать</button>{editable && <><button onClick={() => add('card')}><Plus size={16} />Карточка</button><button onClick={() => add('pin')}><MapPin size={16} />Пин</button><button onClick={() => setImagePicker(defaultPoint())}><ImagePlus size={16} />Изображение</button><button disabled={nodes.length < 2 || edges.length >= 600} onClick={() => beginConnection(true)}><ArrowUpRight size={16} />Стрелка</button><button disabled={nodes.length < 2 || edges.length >= 600} onClick={() => beginConnection(false)}><Minus size={16} />Линия</button></>}<span>{nodes.length} элементов · {edges.length} связей</span></div>
    {connecting ? <p className="campaign-hint" role="status">{connecting.from ? 'Выберите второй элемент для связи.' : 'Выберите первый, затем второй элемент для связи.'}<button onClick={() => setConnecting(undefined)}>Отменить связь</button></p> : editable && <p className="campaign-canvas-help">Правая кнопка на доске — добавить элемент. На карточке или пине — изменить оформление и создать связь.</p>}
    <div className="campaign-map-layout"><div className={`campaign-canvas campaign-board ${connecting ? 'is-connecting' : ''}`} ref={ref} {...pan} aria-label="Дашборд кампании" tabIndex={0} onKeyDown={event => { if (event.key === 'Escape' && connecting) { event.preventDefault(); setConnecting(undefined); } else pan.onKeyDown(event); }} onContextMenu={event => { const rect = event.currentTarget.getBoundingClientRect(); const position = menuPosition(event); setMenu({ position, point: { x: Math.max(0, Math.min(20000, (position.x - rect.left - view.x) / view.scale)), y: Math.max(0, Math.min(20000, (position.y - rect.top - view.y) / view.scale)) } }); }}>
      <div className="campaign-board-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
        <svg className="campaign-board-lines" width={20500} height={20500} aria-hidden="true"><defs><marker id={`arrow-${file.id}`} markerWidth="10" markerHeight="10" refX="9" refY="5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="currentColor" /></marker></defs>{edges.map(edge => {
          const from = nodes.find(node => node.id === edge.from), to = nodes.find(node => node.id === edge.to); if (!from || !to) return null;
          const startX = from.x + (from.kind === 'pin' ? 200 : 230), startY = from.y + (from.kind === 'pin' ? 30 : 70), endX = to.x, endY = to.y + (to.kind === 'pin' ? 30 : 70);
          return <g key={edge.id}><path d={`M${startX},${startY} C${startX + 90},${startY} ${endX - 90},${endY} ${endX},${endY}`} fill="none" stroke="currentColor" strokeWidth={2} markerEnd={edge.arrow ? `url(#arrow-${file.id})` : undefined} /><text x={(startX + endX) / 2} y={(startY + endY) / 2 - 12} textAnchor="middle">{edge.label}</text></g>;
        })}</svg>
        {nodes.map(node => <div key={node.id} data-no-pan className={`campaign-board-card ${node.kind === 'pin' ? 'campaign-board-pin' : ''} ${selected === node.id || connecting?.from === node.id ? 'is-active' : ''}`} style={{ ...appearanceStyle(node.color), left: node.x, top: node.y }} tabIndex={0} aria-label={`${node.kind === 'pin' ? 'Пин' : 'Карточка'}: ${node.name}`} onPointerDown={event => down(event, node)} onPointerMove={move} onPointerUp={() => { drag.current = undefined; }} onPointerCancel={() => { drag.current = undefined; }} onContextMenu={event => setMenu({ position: menuPosition(event), nodeId: node.id })} onClick={() => { if (connecting) connect(node.id); }} onFocus={event => { if (event.target === event.currentTarget && !connecting) setSelected(node.id); }} onKeyDown={event => {
          if (connecting && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); connect(node.id); return; }
          if (!editing || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
          event.preventDefault(); update(node.id, { x: Math.max(0, Math.min(20000, node.x + (event.key === 'ArrowRight' ? 10 : event.key === 'ArrowLeft' ? -10 : 0))), y: Math.max(0, Math.min(20000, node.y + (event.key === 'ArrowDown' ? 10 : event.key === 'ArrowUp' ? -10 : 0))) });
        }}>
          {node.kind === 'pin' ? <CampaignIcon name={node.icon} fallback={MapPin} size={22} /> : node.image && <img src={campaignsApi.media(scope, node.image, true)} alt={node.name} draggable={false} />}<h3>{node.kind !== 'pin' && node.icon && <CampaignIcon name={node.icon} size={18} />}{node.name}</h3>{node.kind !== 'pin' && <p>{node.text}</p>}{node.hidden && <small>Секрет мастера</small>}{node.target && !connecting && <button onClick={() => onNavigate(node.target!)}><Link2 size={14} />Открыть файл</button>}
        </div>)}
      </div>
      {!nodes.length && <div className="campaign-canvas-empty">Доска связей пуста.{editing ? ' Добавьте первую карточку.' : ' Мастер ещё не добавил карточки.'}</div>}
    </div>
    {active && <aside className="campaign-inspector"><header><strong>{editing ? 'Карточка' : active.name}</strong><button aria-label="Закрыть карточку" onClick={() => setSelected(undefined)}><X size={16} /></button></header>
      {editing ? <><label>Вид<select value={active.kind || 'card'} onChange={event => update(active.id, { kind: event.target.value as 'card' | 'pin' })}><option value="card">Карточка</option><option value="pin">Пин</option></select></label><label>Заголовок<input value={active.name} maxLength={200} onChange={event => update(active.id, { name: event.target.value })} /></label><label>Текст<textarea value={active.text} rows={4} onChange={event => update(active.id, { text: event.target.value })} /></label>
        <button onClick={() => decorate(active.id)}><Palette size={16} />Иконка и цвет</button>
        <label>Изображение<select value={active.image || ''} onChange={event => update(active.id, { image: event.target.value || null })}><option value="">Без изображения</option>{files.filter(other => other.kind === 'asset' && other.mime?.startsWith('image/')).map(other => <option key={other.id} value={other.id}>{other.name}</option>)}</select></label>
        <label>Связанный файл<select value={active.target || ''} onChange={event => update(active.id, { target: event.target.value || null })}><option value="">Без ссылки</option>{files.filter(other => other.kind !== 'folder' && other.id !== file.id).map(other => <option key={other.id} value={other.id}>{other.name}</option>)}</select></label>
        <div className="campaign-coordinate-fields">{(['x', 'y'] as const).map(axis => <label key={axis}>{axis.toUpperCase()}<input type="number" min={0} max={20000} value={Math.round(active[axis])} onChange={event => update(active.id, { [axis]: Math.max(0, Math.min(20000, Number(event.target.value))) })} /></label>)}</div>
        <label className="campaign-check"><input type="checkbox" checked={active.hidden} onChange={event => update(active.id, { hidden: event.target.checked })} />Скрытая карточка</label>
        <fieldset><legend>Связь с карточкой</legend><label>Куда<select value={connectTo} onChange={event => setConnectTo(event.target.value)}><option value="">Выберите карточку</option>{nodes.filter(node => node.id !== active.id).map(node => <option value={node.id} key={node.id}>{node.name}</option>)}</select></label><label>Подпись<input value={label} maxLength={200} onChange={event => setLabel(event.target.value)} /></label><label className="campaign-check"><input type="checkbox" checked={arrow} onChange={event => setArrow(event.target.checked)} />Стрелка</label><button disabled={!connectTo || connectTo === active.id} onClick={() => { onChange({ nodes, edges: [...edges, { id: newRequestId(), from: active.id, to: connectTo, arrow, label }] }); setConnectTo(''); setLabel(''); }}>Соединить</button></fieldset>
        {edges.filter(edge => edge.from === active.id || edge.to === active.id).map(edge => <button key={edge.id} className="campaign-danger" onClick={() => onChange({ nodes, edges: edges.filter(other => other.id !== edge.id) })}>Удалить связь: {edge.label || nodes.find(node => node.id === (edge.from === active.id ? edge.to : edge.from))?.name}</button>)}
        <button className="campaign-danger" onClick={() => remove(active.id)}>Удалить карточку</button></> : <><p className="campaign-prewrap">{active.text}</p>{active.target && <button onClick={() => onNavigate(active.target!)}>Открыть связанный файл →</button>}{editable && <button onClick={onEdit}><Pencil size={16} />Редактировать элемент</button>}</>}
    </aside>}</div>
    {menu && <ContextMenu position={menu.position} label={contextNode?.name || 'Дашборд'} onClose={() => setMenu(undefined)} actions={contextNode ? [
      ...(contextNode.target ? [{ label: 'Открыть связанный файл', run: () => onNavigate(contextNode.target!) }] : []),
      ...(editable ? [{ label: 'Редактировать элемент', icon: <Pencil size={16} />, run: () => { onEdit(); setSelected(contextNode.id); } }, { label: 'Изменить иконку', run: () => decorate(contextNode.id) }, { label: 'Изменить цвет', icon: <Palette size={16} />, run: () => decorate(contextNode.id) }, { label: 'Добавить стрелку отсюда', icon: <ArrowUpRight size={16} />, disabled: nodes.length < 2 || edges.length >= 600, run: () => beginConnection(true, contextNode.id) }, { label: 'Добавить линию отсюда', icon: <Minus size={16} />, disabled: nodes.length < 2 || edges.length >= 600, run: () => beginConnection(false, contextNode.id) }, { label: 'Добавить изображение', icon: <ImagePlus size={16} />, run: () => setImagePicker({ nodeId: contextNode.id, x: contextNode.x, y: contextNode.y }) }, { label: 'Удалить элемент', icon: <Trash2 size={16} />, danger: true, run: () => remove(contextNode.id) }] : [{ label: 'Показать описание', run: () => setSelected(contextNode.id) }]),
    ] : [...(editable ? [{ label: 'Добавить карточку', icon: <Plus size={16} />, disabled: nodes.length >= 300, run: () => add('card', menu.point) }, { label: 'Добавить пин', icon: <MapPin size={16} />, disabled: nodes.length >= 300, run: () => add('pin', menu.point) }, { label: 'Добавить изображение', icon: <ImagePlus size={16} />, disabled: nodes.length >= 300, run: () => setImagePicker(menu.point) }, { label: 'Добавить стрелку', icon: <ArrowUpRight size={16} />, disabled: nodes.length < 2 || edges.length >= 600, run: () => beginConnection(true) }, { label: 'Добавить линию', icon: <Minus size={16} />, disabled: nodes.length < 2 || edges.length >= 600, run: () => beginConnection(false) }] : []), { label: 'Вписать доску', icon: <Crosshair size={16} />, run: fit }]} />}
    {decorated && <AppearanceDialog title="Оформление элемента" icon={decorated.icon} color={decorated.color} onIcon={icon => update(decorated.id, { icon })} onColor={color => update(decorated.id, { color })} onClose={() => setAppearance(undefined)} />}
    {imagePicker && <BoardImagePicker files={files} scope={scope} onUploaded={onFilesChanged} onClose={() => setImagePicker(undefined)} onSelect={image => { onEdit(); if (imagePicker.nodeId) update(imagePicker.nodeId, { image: image.id, kind: 'card' }); else add('card', imagePicker, image); setImagePicker(undefined); }} />}
  </div>;
}
