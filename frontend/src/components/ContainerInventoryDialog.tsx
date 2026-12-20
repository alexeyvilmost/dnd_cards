import {useState} from 'react';
import type {Card} from '../types';
import type {RuntimeState} from '../mvp/contracts';
import {containerWeight} from '../character/inventory';
import EntityDetailShell from './EntityDetailShell';
import SheetActionLine from './SheetActionLine';
import './ContainerInventoryDialog.css';
import InventoryBatchEditor,{BatchButton} from './InventoryBatchEditor';
import {projectInventoryMove,type InventoryMove} from '../character/inventoryBatch';

export default function ContainerInventoryDialog({container,runtime,cards,busy,error,onClose,onTransfer,onOpenContainer,onBatch,initialDirection,revision,containers}:{
 container:Card;runtime:RuntimeState;cards:Map<string,Card>;busy:boolean;error?:string|null;onClose:()=>void;
 onTransfer:(card:Card,direction:'in'|'out')=>void;onOpenContainer:(card:Card)=>void;
 onBatch?:(move:InventoryMove)=>void;initialDirection?:'in'|'out';revision?:number;containers?:Card[];
}){
 const [direction,setDirection]=useState(initialDirection);
 const contents=runtime.inventory.filter(r=>r.containerId===container.id);
 const available=runtime.inventory.filter(r=>!r.containerId&&r.cardId!==container.id&&cards.get(r.cardId)?.type!=='container');
 const render=(rows:typeof contents,direction:'in'|'out')=><div className={`container-items is-${direction}`}>{rows.map(row=>{const card=cards.get(row.cardId);if(!card)return <span key={row.cardId}>Загрузка предмета…</span>;return <div className="container-item" key={row.cardId}>
  <SheetActionLine name={card.name} imageUrl={card.image_url} itemRef={card} variant="icon" disabled={busy||row.qty<=0} onActivate={()=>{if(!busy&&row.qty>0){if(card.type==='container')onOpenContainer(card);else onTransfer(card,direction);}}}/>
  {row.qty!==0&&<span className="container-item-quantity" aria-label={`Количество: ${row.qty}`}>{row.qty}</span>}
 </div>})}</div>;
 return <EntityDetailShell title={container.name} labelledById="container-inventory-title" isOpen onClose={onClose} maxWidth={880}>
  <section className="container-inventory"><p>Внутри: {contents.reduce((n,r)=>n+r.qty,0)} шт. · Вес содержимого: {containerWeight(runtime,container.id,id=>cards.get(id)?.weight??0).toFixed(1)} фн</p>
   {error&&<p className="issues" role="alert">{error}</p>}
   {direction&&containers&&containers.length>1&&containers.some(card=>card.id===container.id)&&<label>Контейнер{' '}
    <select value={container.id} disabled={busy} onChange={event=>{
      const card=containers.find(row=>row.id===event.target.value);
      if(card)onOpenContainer(card);
    }}>
      {containers.map(card=><option key={card.id} value={card.id}>{card.name}</option>)}
    </select>
   </label>}
   {onBatch&&<div className="inventory-batch-entrypoints">
    {available.length>0&&<BatchButton disabled={busy||direction==='in'} onClick={()=>setDirection('in')}>Положить несколько</BatchButton>}
    {contents.length>0&&<BatchButton disabled={busy||direction==='out'} onClick={()=>setDirection('out')}>Достать несколько</BatchButton>}
   </div>}
   {direction&&onBatch?<InventoryBatchEditor key={`${container.id}:${direction}:${revision}`} disabled={busy}
    action={direction==='in'?'Положить в контейнер':'Вернуть в инвентарь'}
    rows={(direction==='in'?available:contents).flatMap(row=>{
      const card=cards.get(row.cardId);
      return card&&row.qty>0?[{card,quantity:row.qty}]:[];
    })}
    onCancel={()=>setDirection(undefined)}
    validate={lines=>{
      try { projectInventoryMove(runtime,cards,{containerId:container.id,direction,lines});return null; }
      catch(cause){return cause instanceof Error?cause.message:'Не удалось проверить вместимость';}
    }}
    onConfirm={lines=>onBatch({containerId:container.id,direction,lines})}/>:<>
   <h3>Содержимое</h3>{contents.length?render(contents,'out'):<p className="forge-note">Контейнер пуст</p>}
   <h3>Положить из инвентаря</h3>{available.length?render(available,'in'):<p className="forge-note">Нет доступных вещей на верхнем уровне инвентаря.</p>}
   </>}
  </section>
 </EntityDetailShell>;
}
