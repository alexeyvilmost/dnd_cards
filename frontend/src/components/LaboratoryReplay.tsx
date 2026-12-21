import {useEffect, useRef, useState} from 'react';
import {Bookmark, History, RotateCcw} from 'lucide-react';
import {changeLaboratoryScene,laboratoryHistory,readLaboratoryCopy,restoreLaboratoryCopy,readStoredLaboratoryScene,type LaboratoryHistory,type LaboratoryOperation} from '../solo-combat/laboratorySession';
import {charactersV3Api} from '../character/api';
import PrivateCopy from './PrivateCopy';
import type {SoloCombatState} from '../solo-combat/types';
import type {LaboratoryDice} from '../solo-combat/laboratoryAction';
import './LaboratoryReplay.css';

const captions = {remember: 'Запомнить старт', start: 'Повторить бой', previous: 'Вернуть попытку', action:'Повторить действие'};

export function LaboratoryAccountCopy({id,ownerId,locked,canSave=true,onRestore,setBusy}:{
  id:string;ownerId:string;locked:boolean;canSave?:boolean;onRestore:()=>void;setBusy:(busy:boolean)=>void;
}) {
  const session=useRef<symbol>();
  useEffect(()=>{
    session.current=Symbol();
    return ()=>{session.current=undefined;};
  },[id,ownerId]);
  return <PrivateCopy kind="lab" scope={id} ownerId={ownerId} disabled={locked} canSave={canSave}
    beforeRestore={()=>readStoredLaboratoryScene(id)}
    read={()=>readLaboratoryCopy(id,ownerId)}
    restore={async document=>{
      const current=session.current;
      const active=()=>Boolean(current && current===session.current);
      setBusy(true);
      try {
        await restoreLaboratoryCopy(id,ownerId,document,async()=>{
          const characters=await charactersV3Api.listPreviews();
          return new Set(characters.filter(row=>row.access_mode==='owner' && row.character_type!=='dungeon_crawl').map(row=>row.id));
        },active);
        if(active())onRestore();
      } finally {if(active())setBusy(false);}
    }}
  />;
}

export default function LaboratoryReplay({state,ownerId,locked,onRestore,setBusy,dice={},onDice}: {
  state: SoloCombatState;
  ownerId?:string;
  locked: boolean;
  onRestore: () => void;
  setBusy: (busy: boolean) => void;
  dice?: LaboratoryDice;
  onDice?: (dice: LaboratoryDice) => void;
}) {
  const [history, setHistory] = useState<LaboratoryHistory>({});
  const [confirmation, setConfirmation] = useState<LaboratoryOperation | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const active = useRef(true);
  const changing = useRef(false);
  const id = state.characterId;
  useEffect(() => {
    active.current = true;
    try { setHistory(laboratoryHistory(id)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось прочитать начало боя.'); }
    return () => {active.current = false;};
  }, [id, state]);
  useEffect(() => {setConfirmation(null); setSaved(false);}, [state]);

  const perform = async (operation: LaboratoryOperation) => {
    if (changing.current || locked) return;
    setError(''); setSaved(false);
    if (!confirmation && (operation !== 'remember' || history.start)) {
      setConfirmation(operation);
      return;
    }
    changing.current = true;
    setBusy(true);
    try {
      const updated = operation === 'action'
        ? await changeLaboratoryScene(id, operation, history, () => active.current, dice)
        : await changeLaboratoryScene(id, operation, history, () => active.current);
      if (!active.current) return;
      if (operation === 'remember') { setHistory(updated); setSaved(true); }
      else onRestore();
    } catch (reason) {
      if (active.current) setError(reason instanceof Error ? reason.message : 'Не удалось восстановить сцену.');
    } finally {
      changing.current = false;
      if (active.current) { setConfirmation(null); setBusy(false); }
    }
  };
  const start = history.start;
  return <>
  {ownerId && <LaboratoryAccountCopy id={id} ownerId={ownerId} locked={locked || Boolean(confirmation)} onRestore={onRestore} setBusy={setBusy}/>}
  <section className="lab-replay" aria-label="Повтор боя">
    <h3><Bookmark size={15} aria-hidden /> Начало боя</h3>
    <p>{start ? <>{start.map} · Раунд {start.round} · Участников {start.participants}</>
      : state.outcome === 'active' ? 'Старт ещё не сохранён. Выберите момент, с которого хотите повторять бой.'
        : 'У этой сцены нет сохранённого начала. Для повтора создайте новую сцену.'}</p>
    {confirmation ? <>
      <p role="status">{confirmation === 'remember'
        ? 'Заменить старт текущей расстановкой, инициативой, здоровьем и ресурсами?'
        : confirmation === 'action' ? <>Повторить «{history.action?.name}» с теми же целями и текущими настройками костей? Бой вернётся к моменту перед действием. Текущая попытка заменит предыдущую.</>
        : confirmation === 'previous' ? 'Поменять текущую и предыдущую попытки местами?'
          : <>Начать со старта? Текущая попытка {history.previous ? 'заменит предыдущую.' : 'сохранится для возврата.'}</>}</p>
      <div>
        <button type="button" className="lab-replay__primary" disabled={locked} onClick={() => void perform(confirmation)}>
          {confirmation === 'remember' ? 'Заменить старт' : captions[confirmation]}
        </button>
        <button type="button" disabled={changing.current} onClick={() => setConfirmation(null)}>Отмена</button>
      </div>
    </> : <div>
      {start && <button type="button" className="lab-replay__primary" disabled={locked} onClick={() => void perform('start')}>
        <RotateCcw size={14} aria-hidden /> {captions.start}
      </button>}
      {state.outcome === 'active' && <button type="button" disabled={locked} onClick={() => void perform('remember')}>
        <Bookmark size={14} aria-hidden /> {captions.remember}
      </button>}
      {history.previous && <button type="button" disabled={locked} onClick={() => void perform('previous')}>
        <History size={14} aria-hidden /> {captions.previous}
      </button>}
      {history.action && <button type="button" disabled={locked} onClick={() => void perform('action')}>
        <RotateCcw size={14} aria-hidden /> {captions.action}
      </button>}
    </div>}
    {onDice && <fieldset className="lab-replay__dice" disabled={locked}>
      <legend>Броски при действии героя</legend>
      <label>к20<select aria-label="к20" value={dice.d20 ?? ''} onChange={event => onDice({...dice, d20:Number(event.target.value) || undefined})}>
        <option value="">Случайно</option>
        {Array.from({length:20}, (_, i) => <option key={i+1} value={i+1}>{i+1}</option>)}
      </select></label>
      <label>Другие кости<select aria-label="Другие кости" value={dice.other ?? ''} onChange={event => onDice({...dice, other:event.target.value as LaboratoryDice['other'] || undefined})}>
        <option value="">Случайно</option><option value="min">Минимум</option><option value="max">Максимум</option>
      </select></label>
      {(dice.d20 || dice.other) && <button type="button" onClick={() => onDice({})}>Сбросить броски</button>}
      <p>Действует на все кости при объявлении действия с панели, включая спасброски целей. Отдельные решения и ходы монстров используют обычные броски. При перезагрузке настройка сбросится.</p>
    </fieldset>}
    {saved && <p role="status">Начало боя сохранено в этом браузере.</p>}
    {error && <p role="alert">{error}</p>}
  </section></>;
}
