import {useState} from 'react';
import {Check, Copy} from 'lucide-react';
import type {CharacterTemplate} from '../character/templatesApi';
import {roguelikeApi, type UrvinChallenge, type UrvinDefinition, type UrvinDifficulty, type UrvinJourney} from '../roguelike/api';
import {useSiteSettings} from '../settings';
import RunCharacterIdentity from './RunCharacterIdentity';
import SheetActionLine from './SheetActionLine';

const labels = {easy:'Лёгкая', standard:'Обычная', hard:'Высокая'};
const hint = {easy:'У противников на 20% меньше хитов.', standard:'У противников обычный запас хитов.', hard:'У противников на 20% больше хитов.'};

export function UrvinConditions({journey}:{journey:UrvinJourney}) {
  const [notice,setNotice] = useState('');
  const code=journey.challenge_code;
  const copy = async () => {
    if(!code)return;
    try {await navigator.clipboard.writeText(code);setNotice('Код скопирован');}
    catch {setNotice('Выделите код и скопируйте вручную.');}
  };
  if(!code && !journey.difficulty)return null;
  return <div className="urvin-conditions">
    <span>{labels[journey.difficulty??'standard']} сложность</span>
    {code && <>
      <button type="button" className="roguelike-secondary" onClick={()=>void copy()}>
        {notice==='Код скопирован'?<Check size={14}/>:<Copy size={14}/>} Скопировать код испытания
      </button>
      <code>{code}</code>
      <span role="status">{notice}</span>
    </>}
  </div>;
}

export function UrvinDifficultyPicker({difficulty,onChange,disabled}:{difficulty:UrvinDifficulty;onChange:(level:UrvinDifficulty)=>void;disabled:boolean}) {
  return <div className="urvin-settings">
    <h3>Сложность встреч</h3>
    <div role="group" aria-label="Сложность встреч" className="urvin-mode-switch">
      {(['easy','standard','hard'] as const).map(level=><button type="button" key={level} aria-pressed={difficulty===level}
        disabled={disabled} onClick={()=>onChange(level)}>{labels[level]}</button>)}
    </div>
    <p>{hint[difficulty]} Награды и правила бросков одинаковы.</p>
  </div>;
}

export function ChallengeLookup({definition,presets,busy,onStart,initialCode}:{
  definition?:UrvinDefinition;presets?:CharacterTemplate[];busy:boolean;onStart:(code:string)=>void;initialCode:string;
}) {
  const [code,setCode]=useState(initialCode);
  const [recipe,setRecipe]=useState<UrvinChallenge>();
  const [error,setError]=useState('');
  const [checking,setChecking]=useState(false);
  const settings=useSiteSettings();
  const check=async()=>{
    if(checking || !code.trim() || busy)return;
    setChecking(true);setError('');setRecipe(undefined);
    try{setRecipe(await roguelikeApi.challenge(code.trim()));}
    catch(reason){setError(reason instanceof Error?reason.message:'Не удалось проверить код.');}
    finally{setChecking(false);}
  };
  const aura=definition?.auras.find(item=>item.id===recipe?.aura_id);
  const members=recipe?.templates.flatMap(source=>presets?.filter(row=>row.id===source.template_id)??[])??[];
  return <section className="urvin-settings" aria-label="Проверка кода">
    <form onSubmit={event=>{event.preventDefault();void check();}}>
      <input type="text" aria-label="Код испытания" placeholder="Код испытания U1-…" autoComplete="off" spellCheck={false} value={code}
        disabled={busy||checking} maxLength={64} onChange={event=>{setCode(event.target.value);setRecipe(undefined);setError('');}}/>
      <button type="submit" className="roguelike-secondary" disabled={!code.trim()||busy||checking}>{checking?'Проверяем…':'Проверить код'}</button>
    </form>
    {error&&<p role="alert">{error}</p>}
    {recipe&&(aura&&members.length===recipe.templates.length?<div className="urvin-recipe">
      <strong>{labels[recipe.difficulty]} сложность</strong>
      <p>{hint[recipe.difficulty]} Маршрут и стартовая группа заданы кодом. Каждый бросок совершается заново.</p>
      <div className="urvin-aura-status">
        <SheetActionLine effectRef={aura} name={aura.name} imageUrl={aura.image_url} description={aura.description}
          variant={settings.entityDisplay.effects} iconShape="round" onActivate={()=>{}}/>
        <div><strong>{aura.name}</strong><p>{aura.description}</p></div>
      </div>
      {members.map(item=><RunCharacterIdentity key={item.id} character={item.character} name={item.name}/>)}
      <button type="button" className="roguelike-primary" disabled={busy} onClick={()=>onStart(recipe.code)}>Начать испытание</button>
    </div>:<p role="alert">Не удалось загрузить состав или ауру. Обновите страницу.</p>)}
  </section>;
}
