import {useEffect,useState} from 'react';
import {Link,useLocation,useNavigate} from 'react-router-dom';
import {shopURLFromPage} from '../utils/shopNavigation';
import {Backpack,Flame,Swords,Users} from 'lucide-react';
import {cardsApi,classesApi} from '../api/client';
import type {Card} from '../types';
import type {RoguelikeRun,RoguelikeCommandType} from '../roguelike/api';
import {roguelikeApi} from '../roguelike/api';
import {runCharacters,runCombatURL,runSheetURL,notifyRunUpdated} from '../roguelike/navigation';
import {useInventoryBatch} from '../character/useInventoryBatch';
import InventoryBatchEditor,{BatchStatus} from './InventoryBatchEditor';
import './RunPartyCamp.css';
import HealingPulse from '../audio/HealingPulse';
import UrvinJourney from './UrvinJourney';
import {formatCopper} from '../utils/money';
import {runMoneyCopper} from '../roguelike/money';
import RunParticipantArmorClass from './RunParticipantArmorClass';
import { withoutLegacyRunSuffix } from '../character/familiarLabels';

type PartyCampProps={run:RoguelikeRun;onUpdated:(run:RoguelikeRun)=>void};
export default function RunPartyCamp(props:PartyCampProps){
  return <PartyCamp key={props.run.user_id+':'+props.run.id} {...props}/>;
}
function PartyCamp({run,onUpdated}:PartyCampProps){
  const navigate=useNavigate();
  const location=useLocation();
  const members=runCharacters(run),camp=run.phase==='camp'&&run.status==='active';
  const [commandBusy,setBusy]=useState(false),[error,setError]=useState('');
  const [from,setFrom]=useState(run.character_id),[to,setTo]=useState(members[1]?.id??'');
  const [cards,setCards]=useState<Card[]>([]);
  const [transferOpen,setTransferOpen]=useState(false);
  const [transferred,setTransferred]=useState('');
  const refresh=async()=>{
    onUpdated(await roguelikeApi.get(run.id));notifyRunUpdated();
  };
  const transfer=useInventoryBatch({
    operation:'transfer',owner:run.user_id,scope:run.id,
    commit:async request=>{
      if(request.operation!=='transfer'||request.runId!==run.id||request.runRevision==null)throw Error('Проверьте забег');
      return roguelikeApi.command(run.id,request.runRevision,'transfer_item',{
        from_character_id:request.actorId,to_character_id:request.recipientId,lines:request.lines,
        expected_runtime_revision:request.expectedRevision,expected_recipient_revision:request.recipientRevision,
      },request.commandId);
    },
    accept:async(_,request)=>{
      await refresh();
      if(request.operation==='transfer'){
        const receiver=members.find(member=>member.id===request.recipientId);
        setTransferred(`Передано предметов — ${request.lines.reduce((sum,row)=>sum+row.quantity,0)}. Получатель — ${withoutLegacyRunSuffix(receiver?.name??'участник группы')}.`);
      }
    },
    refresh,
  });
  const busy=commandBusy||transfer.busy||!!transfer.pending;
  const [classNames,setClassNames]=useState<Record<string,string>>({});
  useEffect(()=>{
    let active=true;
    void classesApi.getClasses({limit:100,fields:'list'}).then(result=>{
      if(active)setClassNames(Object.fromEntries(result.classes.map(c=>[c.id,c.name])));
    }).catch(()=>{});
    return()=>{active=false};
  },[]);
  const source=members.find(c=>c.id===from),rows=source?.inventory_items?.filter(r=>!r.container_id)??[];
  const recipient=members.find(c=>c.id===to);
  const sourceIds=rows.map(row=>row.card_id).sort().join(',');
  useEffect(()=>{
    if(!transferOpen)return;
    let active=true;setCards([]);
    void Promise.all(sourceIds?sourceIds.split(',').map(id=>cardsApi.getCard(id)):[]).then(next=>{if(active)setCards(next);})
      .catch(()=>{if(active)setError('Не удалось загрузить предметы');});
    return()=>{active=false};
  },[from,sourceIds,transferOpen]);
  const command=async(type:RoguelikeCommandType,payload:Record<string,unknown>={})=>{
    if(busy)return;setBusy(true);setError('');
    try{
      const next=await roguelikeApi.command(run.id,run.revision,type,payload);onUpdated(next);notifyRunUpdated();
      if(type==='start_encounter'||(next.phase==='combat'&&run.phase!=='combat'))navigate(runCombatURL(next));
    }catch(e){setError(e instanceof Error?e.message:'Не удалось выполнить действие');
      try{onUpdated(await roguelikeApi.get(run.id));}catch{/* keep last confirmed state */}
    }finally{setBusy(false)}
  };
  const earned=[0,300,900,2700,6500].filter(x=>run.experience>=x).length;
  const downed=members.some(c=>c.current_hp<1);
  return <main className="roguelike-shell run-party-camp">
    <Link className="roguelike-back" to="/roguelike">← Все забеги</Link>
    <header className="roguelike-camp-header">
      <div><p className="roguelike-kicker">{run.mode==='urvin'?'УРВИНСКИЙ ЗАБЕГ':camp?'ОБЩИЙ ЛАГЕРЬ':'ГРУППА В БОЮ'}</p><h1><Users size={30}/> {members.length===1?'Одинокий путник':`Группа · ${members.length} героев`}</h1>
        <p>Попытка {run.attempt} · {run.encounters_won} побед · {run.experience} опыта каждому · {run.game_clock_hours} ч.</p></div>
      <div className="roguelike-wallet"><strong>{formatCopper(runMoneyCopper(run))}</strong><span>в общем кошельке</span><strong>{run.supplies}</strong><span>комплектов припасов</span></div>
    </header>
    {error&&<p role="alert" className="roguelike-error">{error}</p>}
    {transferred&&<p role="status">{transferred}</p>}
    <BatchStatus error={transfer.error} pending={!!transfer.pending} busy={commandBusy||transfer.busy} onRetry={()=>void transfer.send()}/>
    {run.mode==='urvin'&&run.journey&&<UrvinJourney run={run} busy={busy} command={command}/>}
    <div className="run-party-controls">
      {camp?<>
        {run.mode!=='urvin'&&<>
        {run.experience>=14000?<button className="roguelike-primary" disabled={busy} onClick={()=>void command('victory')}>Завершить забег</button>
          :<button className="roguelike-primary" disabled={busy||!!run.pending_level||members.some(c=>c.level!==earned)} onClick={()=>void command('start_encounter')}><Swords size={17}/> Следующее столкновение</button>}
        <Link className="roguelike-secondary" to={shopURLFromPage(`/shop/roguelike?roguelike=${run.id}&character=${run.character_id}`,location)}>Магазин</Link>
        </>}
        {members.length>1&&<button className="roguelike-secondary" onClick={()=>setTransferOpen(v=>!v)}><Backpack size={17}/> Передать предметы</button>}
        {run.mode!=='urvin'&&<><button className="roguelike-secondary" disabled={busy||downed} onClick={()=>void command('short_rest')}>Короткий отдых · 1 ч.</button>
        <button className="roguelike-secondary" disabled={busy||downed||run.supplies<members.length} onClick={()=>void command('long_rest',{preserve_preparation:true})}><Flame size={17}/> Долгий отдых · {members.length} припасов</button></>}
      </>:run.mode!=='urvin'&&<Link className="roguelike-primary" to={runCombatURL(run)}><Swords size={17}/> Продолжить бой</Link>}
    </div>
    {run.mode!=='urvin'&&<p className="run-party-help">Отдых общий и синхронный. В листе участника можно потратить его кости хитов, выбрать подготовку или применить способность к союзнику. Кнопки отдыха здесь сохраняют текущую подготовку; короткий отдых не тратит кости хитов.</p>}
    {downed&&camp&&<p className="run-party-help">Есть участник с 0 хитов: сначала помогите ему действием союзника. Все изменения сохраняются в его листе.</p>}
    <section className="run-party-roster" aria-label="Участники группы">
      {members.map(c=><article key={c.id} className={`run-party-member${c.current_hp<1?' is-downed':''}`}>
        <HealingPulse id={c.id} hp={c.current_hp}/>
        <Link to={runSheetURL(run,c.id)} className="run-party-portrait">{c.avatar_url?<img src={c.avatar_url} alt={withoutLegacyRunSuffix(c.name)}/>:<Users size={48}/>}</Link>
        <div className="run-party-member-info"><h2>{withoutLegacyRunSuffix(c.name)}</h2><p>{classNames[c.class_id??'']??'Персонаж'} · уровень {c.level} · <RunParticipantArmorClass character={c}/></p>
          <div className="run-party-hp" role="progressbar" aria-label={`Хиты: ${withoutLegacyRunSuffix(c.name)}`} aria-valuemin={0} aria-valuemax={c.max_hp} aria-valuenow={c.current_hp}><i style={{width:`${Math.min(100,100*c.current_hp/Math.max(1,c.max_hp))}%`}}/></div>
          <strong>{c.current_hp} / {c.max_hp} хитов</strong>
          <div className="run-party-member-links"><Link to={runSheetURL(run,c.id)}>Лист · действия и лечение</Link>
            {camp&&c.level<earned&&<Link to={`/character-forge/${c.id}?levelup=1&roguelike=${run.id}`}>Повысить до {c.level+1} уровня</Link>}
          </div>
        </div>
      </article>)}
    </section>
    {camp&&transferOpen&&<section className="run-party-transfer" aria-label="Передача предметов">
      <h2>Из рюкзака в рюкзак</h2><p>Экипированные, настроенные и связанные предметы сначала нужно освободить. Содержимое контейнера не передаётся вместе с ним.</p>
      <div className="run-party-transfer-fields"><label>Отправитель<select disabled={busy} value={from} onChange={e=>{
        const next=e.target.value;
        if(next===to)setTo(from);
        setFrom(next);setTransferred('');
      }}>{members.map(c=><option key={c.id} value={c.id}>{withoutLegacyRunSuffix(c.name)}</option>)}</select></label>
        <label>Получатель<select disabled={busy} value={to} onChange={e=>setTo(e.target.value)}><option value="">Выберите участника</option>{members.filter(c=>c.id!==from).map(c=><option key={c.id} value={c.id}>{withoutLegacyRunSuffix(c.name)}</option>)}</select></label>
      </div>
      {source&&<InventoryBatchEditor key={`${from}:${to}:${source.runtime_revision}:${recipient?.runtime_revision}:${run.revision}`}
        action="Передать выбранное" disabled={busy}
        rows={cards.map(card=>({card,quantity:rows.find(row=>row.card_id===card.id)?.qty??0,
          reason:source.inventory_items?.some(row=>row.container_id===card.id)?'Сначала освободите контейнер':
            (source.turn_state?.attuned_ids as string[]|undefined)?.includes(card.id)?'Сначала прекратите настройку':undefined}))}
        validate={()=>!recipient||recipient.id===from?'Выберите получателя':
          source.runtime_revision==null||recipient.runtime_revision==null?'Обновите список участников':null}
        onConfirm={lines=>{
          if(!recipient||recipient.runtime_revision==null||source.runtime_revision==null||busy)return;
          setTransferred('');setError('');
          void transfer.send({operation:'transfer',runId:run.id,runRevision:run.revision,actorId:from,
            expectedRevision:source.runtime_revision,recipientId:recipient.id,recipientRevision:recipient.runtime_revision,lines});
        }}/>}
    </section>}
  </main>;
}
