import {useState} from 'react';
import {Check, ListChecks} from 'lucide-react';
import type {InventoryLine} from '../character/inventoryBatch';
import type {Card} from '../types';
import {useSiteSettings} from '../settings';
import SheetActionLine from './SheetActionLine';
import {formatCopper} from '../utils/money';
import './InventoryBatchEditor.css';

export interface BatchRow {card:Card; quantity:number; reason?:string; detail?:string}
interface Props {
  rows:BatchRow[];
  action:string;
  disabled?:boolean;
  price?:(card:Card,quantity:number)=>number|null;
  validate?:(lines:InventoryLine[])=>string|null;
  onConfirm:(lines:InventoryLine[],total:number)=>void;
  onCancel?:()=>void;
}

export function BatchButton({onClick,disabled,children='Выбрать несколько'}:{
  onClick:()=>void; disabled?:boolean; children?:string;
}){
  return <button type="button" className="inventory-batch-button" onClick={onClick} disabled={disabled}>
    <ListChecks size={16} aria-hidden="true"/>{children}
  </button>;
}

export function BatchStatus({error,pending,busy,onRetry}:{
  error:string; pending:boolean;busy:boolean;onRetry:()=>void;
}){
  return <>
    {error&&<p role="alert" className="inventory-batch-error">{error}</p>}
    {pending&&!busy&&<div className="inventory-batch-retry" role="status">
      <span>Операция ожидает подтверждения</span>
      <button type="button" className="inventory-batch-button" onClick={onRetry}>Повторить запрос</button>
    </div>}
  </>;
}

export default function InventoryBatchEditor({rows,action,price,disabled,validate,onConfirm,onCancel}:Props){
  const {entityDisplay}=useSiteSettings();
  const [selection,setSelection]=useState<Record<string,number>>({});
  const chosen=rows.filter(({card})=>Object.hasOwn(selection,card.id));
  const lines=chosen.map(({card})=>({card_id:card.id,quantity:selection[card.id]}));
  const allowed=rows.filter(row=>!row.reason&&row.quantity>0);
  const total=chosen.reduce((sum,{card})=>sum+(price?.(card,selection[card.id])??0),0);
  const quantity=lines.reduce((sum,line)=>sum+line.quantity,0);
  const valid=chosen.length===Object.keys(selection).length && chosen.every(row=>{
    const n=selection[row.card.id];
    return !row.reason && Number.isSafeInteger(n) && n>=1 && n<=Math.min(row.quantity,10000) &&
      (!price||price(row.card,n)!=null);
  });
  const issue=!valid?'Проверьте количество выбранных предметов':lines.length?validate?.(lines):null;
  const toggle=(id:string)=>{
    const next={...selection};
    if(Object.hasOwn(next,id))delete next[id];
    else next[id]=1;
    setSelection(next);
  };
  return <div className="inventory-batch">
    <div className="inventory-batch-bar">
      <button type="button" disabled={disabled||!allowed.length} onClick={()=>setSelection(Object.fromEntries(
        allowed.slice(0,64).map(row=>[row.card.id,Math.min(row.quantity,10000)])))}>
        {allowed.length>64?'Первые 64 стопки':'Выбрать всё'}
      </button>
      <button type="button" disabled={disabled||!Object.keys(selection).length} onClick={()=>setSelection({})}>Снять выделение</button>
      {onCancel&&<button type="button" disabled={disabled} onClick={onCancel}>Отмена</button>}
    </div>
    <div className={entityDisplay.items==='icon'?'cs-action-tiles inventory-batch-icons':'sheet-item-cols inventory-batch-rows'}>
      {rows.map(({card,quantity:stock,reason,detail})=>{
        const selected=Object.hasOwn(selection,card.id);
        const blocked=reason||(stock<1?'Предмет недоступен':!selected&&chosen.length>=64?'Можно выбрать до 64 стопок':undefined);
        return <div key={card.id} className="inventory-batch-entry">
          <SheetActionLine itemRef={card} variant={entityDisplay.items} name={card.name} imageUrl={card.image_url}
            selected={selected} disabled={disabled||!!blocked} disabledTitle={blocked} inlineDisabledReason={!!blocked}
            detail={`${stock} шт.${detail?' · '+detail:''}`} onActivate={()=>{if(!disabled&&!blocked)toggle(card.id);}}/>
          {selected&&<Check size={17} className="inventory-batch-mark" aria-hidden="true"/>}
          {entityDisplay.items==='icon'&&<small>×{stock}</small>}
        </div>;
      })}
    </div>
    {!rows.length&&<p>Нет предметов для выбора.</p>}
    {chosen.map(({card,quantity:stock,detail})=>{
      const n=selection[card.id],amount=price?.(card,n);
      return <div className="inventory-batch-line" key={card.id}>
        <div><strong>{card.name}</strong>{detail&&<small>{detail}</small>}</div>
        <label>
          <input type="number" aria-label={`Количество — ${card.name}`} disabled={disabled} value={n||''}
            min={1} max={Math.min(stock,10000)} step={1} onChange={event=>setSelection({...selection,[card.id]:Number(event.target.value)})}/>
          <span>из {stock}</span>
        </label>
        {price&&<span className="inventory-batch-amount">{amount==null?'—':formatCopper(amount)}</span>}
      </div>;
    })}
    {issue&&<p role="alert" className="inventory-batch-error">{issue}</p>}
    <div className="inventory-batch-footer">
      <div role="status">Стопок {chosen.length} · Предметов {valid?quantity:'—'}
        {price&&<strong>Получите {valid?formatCopper(total):'—'}</strong>}
      </div>
      <button type="button" disabled={disabled||!lines.length||!!issue} onClick={()=>onConfirm(lines,total)}>{action}</button>
    </div>
  </div>;
}
