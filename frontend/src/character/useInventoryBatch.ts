import {useEffect, useRef, useState} from 'react';
import type {InventoryLine} from './inventoryBatch';
import {newRequestId} from '../api/requestId';

export type BatchIntent = {
  actorId:string; expectedRevision:number; lines:InventoryLine[];
  runId?:string; runRevision?:number;
} & (
  {operation:'sale'; expectedCopper:number}
  | {operation:'transfer'; recipientId:string; recipientRevision:number}
  | {operation:'move'; containerId:string; direction:'in'|'out'}
);
export type InventoryCommand = BatchIntent & {commandId:string};

function read(key:string, operation:BatchIntent['operation'],scope:string):InventoryCommand|null {
  try {
    const saved=JSON.parse(localStorage.getItem(key)??'null') as InventoryCommand|null;
    if(!saved || saved.operation!==operation || !saved.actorId || !saved.commandId ||
      (saved.operation==='move'?saved.actorId:saved.runId??saved.actorId)!==scope ||
      !Number.isSafeInteger(saved.expectedRevision) || !Array.isArray(saved.lines) || !saved.lines.length ||
      saved.lines.length>64 || !saved.lines.every(row=>row?.card_id && Number.isSafeInteger(row.quantity) && row.quantity>0 && row.quantity<=10000))return null;
    return saved;
  } catch {return null;}
}

/** A pending command survives reopening its surface. Only the original POST
 * can prove rejection. A lost response or failed receipt refresh keeps its id. */
export function useInventoryBatch<T>({operation,owner,scope,commit,accept,refresh,onBusyChange}:{
  operation:BatchIntent['operation']; owner:string; scope:string;
  commit:(request:InventoryCommand)=>Promise<T>;
  accept:(result:T,request:InventoryCommand)=>Promise<void>|void;
  refresh:()=>Promise<void>;
  onBusyChange?:(busy:boolean)=>void;
}) {
  const key=['boh:inventory-batch:v1',owner,scope,operation].map(encodeURIComponent).join(':');
  const [pending,setPending]=useState(()=>read(key,operation,scope));
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const active=useRef(false);
  const currentKey=useRef(key);
  currentKey.current=key;
  const mounted=useRef(false);
  useEffect(()=>{
    mounted.current=true;
    setBusy(false);setPending(read(key,operation,scope));
    const sync=()=>{if(!active.current)setPending(read(key,operation,scope));};
    setError('');
    const listener=(e:StorageEvent)=>{if(e.key===key || e.key===null)sync();};
    window.addEventListener('storage',listener);
    return ()=>{mounted.current=false;window.removeEventListener('storage',listener);};
  },[key,operation,scope]);

  const send=async (intent?:BatchIntent)=>{
    if(active.current || (intent && (pending || intent.operation!==operation)))return false;
    const stored=read(key,operation,scope);
    if(stored && (intent || stored.commandId!==pending?.commandId)){
      setPending(stored);setError('Сначала подтвердите предыдущую операцию');return false;
    }
    const request=intent?{...intent,commandId:newRequestId()}:pending;
    if(!request)return false;
    const isCurrent=()=>mounted.current && currentKey.current===key;
    const clear=()=>{
      const saved=read(key,operation,scope);
      try{
        if(saved?.commandId===request.commandId)localStorage.removeItem(key);
      }catch{
        // A stale receipt is safe to replay. Never turn a confirmed command
        // into a new request if storage was disabled during the round trip.
      }
      if(isCurrent())setPending(read(key,operation,scope));
    };
    if(intent){
      try {
        localStorage.setItem(key,JSON.stringify(request));
      } catch {
        setError('Браузер не смог сохранить запрос для повтора. Разрешите локальное хранение и попробуйте снова.');
        return false;
      }
    }
    active.current=true;
    setPending(request);setBusy(true);onBusyChange?.(true);setError('');
    let accepted=false;
    try {
      const result=await commit(request);
      accepted=true;
      if(isCurrent())await accept(result,request);
      clear();
      return true;
    } catch (cause) {
      const error=cause as {status?:number;response?:{status?:number}};
      const status=error?.status??error?.response?.status;
      const rejected=!accepted && status && status>=400 && status<500 && ![408,425,429].includes(status);
      if(rejected){
        clear();
        if(isCurrent() && status===409){
          try{await refresh();}catch{setError('Состояние изменилось. Обновите страницу перед повтором.');return false;}
        }
      }
      if(isCurrent())setError(rejected && cause instanceof Error?cause.message:
        'Нет подтверждения операции. Безопасно повторите тот же запрос.');
      return false;
    } finally {
      active.current=false;
      if(isCurrent())setBusy(false);
      onBusyChange?.(false);
    }
  };
  return {pending,busy,error,send};
}
