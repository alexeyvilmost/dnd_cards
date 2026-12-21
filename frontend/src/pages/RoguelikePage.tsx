import { useEffect, useRef, useState } from 'react';
import { RotateCcw, Trophy } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { charactersV3Api } from '../character/api';
import {isRunEligible} from '../roguelike/eligibility';
import CharacterTemplateLibrary from '../components/CharacterTemplateLibrary';
import RunPartyCamp from '../components/RunPartyCamp';
import {UrvinStash} from '../components/UrvinJourney';
import type { ForgeCharacter } from '../character/types';
import { roguelikeApi, type RoguelikeRun, type UrvinDefinition, type UrvinDifficulty } from '../roguelike/api';
import {ChallengeLookup, UrvinConditions, UrvinDifficultyPicker} from '../components/UrvinChallenge';
import {RunCombatHistory} from '../components/RunCombatStats';
import SheetActionLine from '../components/SheetActionLine';
import {useSiteSettings} from '../settings';
import '../components/UrvinJourney.css';
import './RoguelikePage.css';
import MerchantSettingsDialog from '../components/MerchantSettingsDialog';
import {merchantSettingsApi} from '../api/entityTags';
import RunCharacterIdentity from '../components/RunCharacterIdentity';
import {runCharacters,notifyRunUpdated,runCombatURL} from '../roguelike/navigation';
import {auraAllowsParty, repeatSelection, runClock} from '../roguelike/runHistory';
import {runMoneyCopper} from '../roguelike/money';
import {formatCopper} from '../utils/money';
import RoguelikeHistory, {RunStartDate} from './RoguelikeHistory';
import UrvinRepeatStart from './UrvinRepeatStart';
import {type CharacterTemplate} from '../character/templatesApi';
import HoverCard from '../components/HoverCard';
import {useCombatDialogFocus} from '../components/useCombatDialogFocus';

const RUN_SELECTION_HELP = 'Выберите от 1 до 6 персонажей 1-го уровня любого класса. Можно сочетать пресеты и своих персонажей. Для каждого будет создан отдельный игровой лист; исходные персонажи останутся без изменений.';

function errorMessage(reason: unknown): string {
  if (reason instanceof Error) return reason.message;
  return 'Операция не выполнена';
}

function RunList() {
  const settings=useSiteSettings();
  const [mode,setMode]=useState<'classic'|'urvin'>('classic'),[definition,setDefinition]=useState<UrvinDefinition>(),[aura,setAura]=useState('');
  const [modeError,setModeError]=useState('');
  const [difficulty,setDifficulty]=useState<UrvinDifficulty>('standard');
  const [play,setPlay]=useState<'normal'|'challenge'|'code'>('normal');
  const [lookup,setLookup]=useState({code:'',revision:0});
  const creatingChallenge=mode==='urvin' && play==='challenge';
  const usingCode=mode==='urvin' && play==='code';
  const loadModes=()=>{setModeError('');void roguelikeApi.modes().then(setDefinition).catch(()=>setModeError('Не удалось загрузить ауры.'));};
  useEffect(loadModes,[]);
  const [manageShop,setManageShop]=useState(false),[shopSettingsOpen,setShopSettingsOpen]=useState(false);
  useEffect(()=>{void merchantSettingsApi.get().then(s=>setManageShop(s.can_manage)).catch(()=>{})},[]);
  const navigate = useNavigate();
  const [runs, setRuns] = useState<RoguelikeRun[]>([]);
  const [characters, setCharacters] = useState<ForgeCharacter[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [presets, setPresets] = useState<CharacterTemplate[]>([]);
  const [availablePresets, setAvailablePresets] = useState<CharacterTemplate[]>();
  const [repeatNotice, setRepeatNotice] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [naming, setNaming] = useState(false);
  const dialogRef = useCombatDialogFocus(naming);
  const count = (creatingChallenge?0:selected.length) + presets.length;
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const auraReady = mode !== 'urvin' || auraAllowsParty(definition?.auras.find(item => item.id === aura), count);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([roguelikeApi.listSelection(), charactersV3Api.list()])
      .then(([selection, loadedCharacters]) => {
        if (!active) return;
        setRuns(selection.runs);
        const candidates = loadedCharacters.filter(isRunEligible);
        setCharacters(candidates);
      })
      .catch((reason) => active && setError(errorMessage(reason)))
      .finally(() => active && setLoading(false));
    return () => { active = false; };
  }, []);

  const repeatParty = (run: RoguelikeRun) => {
    const party = repeatSelection(run, characters, availablePresets, definition);
    if ('reason' in party) return party.reason;
    setError(null);
    setMode(party.mode);
    setPlay('normal');
    setDifficulty(run.journey?.difficulty??'standard');
    setAura(party.aura);
    setSelected(party.selected);
    setPresets(party.presets);
    setNames(party.names);
    setRepeatNotice('Состав выбран по текущим версиям листов и пресетов. Проверьте группу и режим перед стартом.' +
      (party.mode === 'urvin' && !party.aura ? ' Выберите доступную стартовую ауру.' : ''));
    heading.current?.focus();
    heading.current?.scrollIntoView?.({block:'start'});
  };
  const create = async (challengeCode?:string) => {
    if (busy || (!challengeCode && (!count || count > 6 || !auraReady || (!creatingChallenge && presets.some(preset => !names[preset.id]?.trim()))))) return;
    setBusy(true);
    setError(null);
    try {
      const options = {...(mode === 'urvin' ? {mode, aura_id: aura, ...(difficulty!=='standard'?{difficulty}:{}), ...(creatingChallenge?{challenge:true}:{})} : {}),
        ...(presets.length ? {templates: presets.map(preset => ({template_id: preset.id, name: creatingChallenge?preset.name:names[preset.id]?.trim()}))} : {})};
      const run = challengeCode ? await roguelikeApi.create([],{mode:'urvin',challenge_code:challengeCode})
        : Object.keys(options).length ? await roguelikeApi.create(creatingChallenge?[]:selected, options) : await roguelikeApi.create(selected);
      navigate(`/roguelike/${run.id}`);
    } catch (reason) {
      setError(errorMessage(reason));
      setBusy(false);
    }
  };
  const removeRun = async (id: string) => {
    if(busy) return;
    setBusy(true); setError(null);
    try {await roguelikeApi.remove(id); setRuns(rows => rows.filter(run => run.id !== id));}
    catch(reason) {setError(errorMessage(reason));}
    finally {setBusy(false);}
  };

  return (
    <main className="roguelike-shell roguelike-start">
      <section className="roguelike-hero">
        <p className="roguelike-kicker">РЕЖИМ ЗАБЕГА</p>
        <h1 ref={heading} tabIndex={-1}>{mode==='urvin'?'Урвинский забег':'Дорога до шестого уровня'}</h1>
        <p>{mode==='urvin'?'Выберите ауру и проложите собственный путь через битвы, события и привалы к финальному хранителю.':'Проведите героев через случайные столкновения, развивайте сборки и наберите 14 000 опыта.'}</p>
        <div className="urvin-mode-switch" role="group" aria-label="Вариант забега">
          <button aria-pressed={mode==='classic'} onClick={()=>setMode('classic')}>Классический</button>
          <button aria-pressed={mode==='urvin'} onClick={()=>setMode('urvin')}>Урвинский забег</button>
        </div>
      </section>

      {shopSettingsOpen&&<MerchantSettingsDialog onClose={()=>setShopSettingsOpen(false)}/>}
      {error && <div className="roguelike-error" role="alert">{error}</div>}
      {loading ? <p>Загружаем забеги…</p> : (
        <div className="roguelike-grid roguelike-start-columns">
          <section className="roguelike-card">
            <div className="run-start-heading"><h2>Начать новый забег</h2>
              <HoverCard content={<div className="run-selection-help" role="tooltip">{RUN_SELECTION_HELP}</div>}>
                <button type="button" className="run-help-button" aria-label="Как собрать группу" aria-description={RUN_SELECTION_HELP}>?</button>
              </HoverCard>
            </div>
            {repeatNotice && <p className="run-repeat-notice" role="status">{repeatNotice}</p>}
            {mode==='urvin'&&<div className="urvin-settings">
              <div role="group" aria-label="Условия старта" className="urvin-mode-switch">
                {(['normal','challenge','code'] as const).map((value,index)=><button type="button" key={value} disabled={busy}
                  aria-pressed={play===value} onClick={()=>{setPlay(value);setRepeatNotice('');setError(null);if(value!=='code')setLookup({code:'',revision:0});}}>
                  {['Своя группа','Создать испытание','По коду'][index]}</button>)}
              </div>
              {creatingChallenge&&<p>Выберите пресеты и ауру. После старта можно поделиться кодом. Он повторит состав, сложность и маршрут. Броски у всех свои.</p>}
              {usingCode&&<ChallengeLookup key={lookup.revision} initialCode={lookup.code} definition={definition} presets={availablePresets} busy={busy} onStart={code=>void create(code)}/>}
              {!usingCode&&<UrvinDifficultyPicker difficulty={difficulty} onChange={setDifficulty} disabled={busy}/>}
            </div>}
            {mode==='urvin'&&!usingCode&&<section className="urvin-aura-picker"><h3>Стартовая аура</h3>
              {!definition?<p>{modeError||'Загружаем ауры…'}{modeError&&<button onClick={loadModes}>Повторить</button>}</p>:<div className="cs-action-tiles">{definition.auras.map(effect=>{
                return <SheetActionLine key={effect.id} effectRef={effect} name={effect.name} imageUrl={effect.image_url}
                  description={effect.description} variant={settings.entityDisplay.effects} iconShape="round" selected={aura===effect.id}
                  disabled={busy||!auraAllowsParty(effect,count)} disabledTitle="Эта аура недоступна для группы такого размера" onActivate={()=>setAura(effect.id)}/>;
              })}</div>}
              <p>{aura&&!auraReady?'Выберите другую ауру для этой группы.':definition?.auras.find(a=>a.id===aura)?.description??'Выберите одну ауру. Она действует на всю группу.'}</p>
            </section>}
            <div hidden={usingCode}><CharacterTemplateLibrary forRun runSelection={{selectedIds: presets.map(preset => preset.id), full: count >= 6, busy, onLoaded: setAvailablePresets,
              onToggle: preset => {setPresets(rows => rows.some(row => row.id === preset.id) ? rows.filter(row => row.id !== preset.id) : [...rows, preset]);
                setNames(current => ({...current, [preset.id]: current[preset.id] ?? preset.name}));}}} /></div>
            {!usingCode && !creatingChallenge&&<><div className="run-selection-divider"><h3>Ваши персонажи</h3></div>
            {characters.length ? (
              <>
                <div className="run-party-selection" role="group" aria-label="Состав группы">
                  {characters.map(character=><label key={character.id}><input type="checkbox" checked={selected.includes(character.id)} disabled={busy || (!selected.includes(character.id)&&count>=6)}
                    onChange={e=>setSelected(ids=>e.target.checked?[...ids,character.id]:ids.filter(id=>id!==character.id))}/>
                    <RunCharacterIdentity character={character} /></label>)}
                </div>
              </>
            ) : (
              <p>Нет свободных подходящих персонажей. Выберите пресеты выше или <Link to="/character-forge">создайте персонажа</Link>.</p>
            )}</>}
            {!usingCode&&<div className="run-start-footer"><span>Выбрано {count} / 6</span>
              <button type="button" className="roguelike-primary" disabled={busy || !count || count>6 || !auraReady} onClick={() => presets.length&&!creatingChallenge ? setNaming(true) : void create()}>
                {busy ? 'Создаём…' : creatingChallenge?`Начать испытание · ${count}`:`Начать забег · ${count}`}
              </button>
            </div>}
          </section>

          <RoguelikeHistory runs={runs} busy={busy} onBusy={setBusy} onRemove={removeRun} onRepeat={repeatParty} onChallenge={code=>{
            setMode('urvin');setPlay('code');setLookup(current=>({code,revision:current.revision+1}));setRepeatNotice('');setError(null);
            heading.current?.focus();heading.current?.scrollIntoView?.({block:'start'});
          }}/>
        </div>
      )}
      {manageShop&&<button className="roguelike-secondary run-shop-settings" onClick={()=>setShopSettingsOpen(true)}>Настройки магазина забега</button>}
      {naming && <div className="character-template-backdrop"><section className="character-template-dialog" role="dialog" aria-modal="true" aria-label="Имена участников группы" ref={dialogRef} tabIndex={-1}
        onKeyDown={event => {if (event.key === 'Escape' && !busy) setNaming(false);}}>
        <h2>Имена участников группы</h2>
        {presets.map(preset => <label key={preset.id}>{preset.name}<input maxLength={100} value={names[preset.id] ?? preset.name} disabled={busy}
          onChange={event => setNames(current => ({...current, [preset.id]: event.target.value}))} /></label>)}
        {selected.length > 0 && <p>Также в группе: {characters.filter(c => selected.includes(c.id)).map(c => c.name).join(', ')}.</p>}
        {error && <p role="alert">{error}</p>}
        <div className="character-template-dialog-actions"><button type="button" className="roguelike-primary" disabled={busy || presets.some(p => !names[p.id]?.trim())} onClick={() => void create()}>
          {busy ? 'Создаём…' : 'Создать и начать забег'}</button>
          <button type="button" className="roguelike-secondary" disabled={busy} onClick={() => setNaming(false)}>Отмена</button></div>
      </section></div>}
    </main>
  );
}

function RunCamp({ id }: { id: string }) {
  const navigate = useNavigate();
  const resumeCombat = new URLSearchParams(useLocation().search).get('resume') === 'combat';
  const settings = useSiteSettings();
  const [run, setRun] = useState<RoguelikeRun | null>(null);
  const [error, setError] = useState('');
  const [claimBusy,setClaimBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void roguelikeApi.get(id).then((next) => {
      if (!active) return;
      setRun(next);
      if (resumeCombat && next.status === 'active' && next.phase === 'combat' && next.mode !== 'urvin') {
        navigate(runCombatURL(next), { replace: true });
      }
    }).catch((e: unknown) => active && setError(errorMessage(e)));
    return () => { active = false; };
  }, [id, navigate, resumeCombat]);
  const retry = async () => {
    if (!run || claimBusy) return;
    setClaimBusy(true);
    try {
      const next = await roguelikeApi.command(run.id, run.revision, 'retry');
      setRun(next);
    } catch (e) { setError(errorMessage(e)); } finally { setClaimBusy(false); }
  };
  const claimStash = async (cardId:string,characterId:string) => {
    if(!run||run.status!=='victory'||claimBusy)return;
    setClaimBusy(true);setError('');
    try{
      setRun(await roguelikeApi.command(run.id,run.revision,'claim_stash',{card_id:cardId,character_id:characterId}));
      notifyRunUpdated();
    }catch(reason){
      setError(errorMessage(reason));
      try{setRun(await roguelikeApi.get(run.id));}catch{/* Preserve the last confirmed run. */}
    }finally{setClaimBusy(false);}
  };
  if(run?.status==='active')return <RunPartyCamp run={run} onUpdated={setRun}/>;
  const title = run?.status === 'victory'
    ? 'Победа!'
    : run?.status === 'defeat'
      ? 'Поражение'
      : run
        ? 'Забег завершён'
        : 'Открываем лист…';

  return <main className="roguelike-shell">
    <section className="roguelike-hero roguelike-ending">
      {run?.status === 'victory' && <Trophy size={54} aria-hidden="true" />}
      {run?.status === 'defeat' && <RotateCcw size={48} aria-hidden="true" />}
      <p className="roguelike-kicker">ЗАБЕГ ЗАВЕРШЁН</p>
      <h1>{title}</h1>
      {error && <p className="roguelike-error" role="alert">{error}</p>}
      {run && <>
        <div className="run-ending-members" aria-label="Участники забега">
          {runCharacters(run).map(member => <RunCharacterIdentity key={member.id} character={member}/>)}
        </div>
        <div className="run-row-dates">
          <span>{run.mode === 'urvin' ? 'Урвинский забег' : 'Классический забег'}</span>
          <RunStartDate run={run}/>
        </div>
        {run.mode === 'urvin' && run.journey?.aura && <div className="run-ending-aura">
          <span>Стартовая аура</span>
          <SheetActionLine effectRef={run.journey.aura} name={run.journey.aura.name} imageUrl={run.journey.aura.image_url}
            description={run.journey.aura.description} variant={settings.entityDisplay.effects} iconShape="round" onActivate={()=>{}}/>
        </div>}
        {run.mode==='urvin'&&run.journey&&<UrvinConditions journey={run.journey}/>}
        <div className="roguelike-ending-stats" aria-label="Результат забега">
          <span><strong>{run.experience.toLocaleString('ru-RU')}</strong><small>опыта каждому</small></span>
          <span><strong>{run.encounters_won}</strong><small>выиграно боёв</small></span>
          <span><strong>{run.attempt}</strong><small>попытка</small></span>
          {Number.isInteger(run.game_clock_hours) && <span><strong>{runClock(run)}</strong><small>игровое время</small></span>}
          {Number.isInteger(run.gold) && <span><strong>{formatCopper(runMoneyCopper(run))}</strong><small>в кошельке</small></span>}
          {run.mode === 'urvin' && run.journey?.nodes
            ? <span><strong>{run.journey.nodes.filter(node => node.completed).length}</strong><small>пройдено комнат</small></span>
            : Number.isInteger(run.supplies) && <span><strong>{run.supplies}</strong><small>осталось припасов</small></span>}
        </div>
        <RunCombatHistory run={run}/>
      </>}
      <div className="roguelike-ending-actions">
        {run && <UrvinRepeatStart key={run.id} run={run} busy={claimBusy} onBusy={setClaimBusy}/>}
        {run?.status === 'defeat' && <button type="button" className="roguelike-primary" disabled={claimBusy} onClick={() => void retry()}>
          <RotateCcw size={17} aria-hidden="true" /> Повторить с контрольной точки
        </button>}
        <Link className="roguelike-secondary" to="/roguelike">Все забеги</Link>
      </div>
    </section>
    {run?.status==='victory'&&run.mode==='urvin'&&!!run.journey?.stash?.length&&<section className="roguelike-card urvin-room-panel">
      <UrvinStash run={run} busy={claimBusy} onClaim={(cardId,characterId)=>void claimStash(cardId,characterId)}/>
    </section>}
  </main>;
}

export default function RoguelikePage() {
  const { id } = useParams<{ id: string }>();
  return id ? <RunCamp id={id} /> : <RunList />;
}
