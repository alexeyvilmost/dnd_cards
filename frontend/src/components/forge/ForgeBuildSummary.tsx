import {useState} from 'react';
import {ChevronDown, Footprints, Heart, Shield} from 'lucide-react';
import type {AssembledCharacter} from '../../character/assemble';
import {draftClassLevels} from '../../character/multiclass';
import {collectPassiveMechanics} from '../../character/resourceInit';
import {buildCharacterContext, forgeToRuntimeState} from '../../character/runtime';
import {runtimeSeedFromSavePayload} from '../../character/saveCharacter';
import type {CharacterRuleState} from '../../character/rules/types';
import {ABILITY_KEYS, ABILITY_LABEL_RU, type CharacterDraft} from '../../character/types';
import {bonusOf} from '../../character/pointBuy';
import {breakdownValue} from '../../engine/breakdown';
import {labelOf, SKILL_ABILITY, SKILLS} from '../../mechanics/registries';
import ValueBreakdownPanel from '../ValueBreakdownPanel';

type Build = {draft:CharacterDraft; assembled:AssembledCharacter; ruleState:CharacterRuleState};
type Origin = 'raceId' | 'lineageId' | 'classId' | 'subclassId' | 'backgroundId';
const signed = (n:number) => n > 0 ? `+${n}` : String(n);

// Draft defaults in the engine are valid for intermediate projections, but
// should not appear as a chosen hit die, ability or species in the editor.
function values({draft, assembled, ruleState}:Build) {
  return {
    hp: draft.classId && draft.classId === assembled.klass?.id && draft.abilities.con != null ? ruleState.maxHP : null,
    ac: draft.abilities.dex != null ? ruleState.armorClass : null,
    speed: draft.raceId && draft.raceId === assembled.race?.id ? ruleState.speed : null,
    skills: ruleState.proficiencies.skills,
  };
}

export function forgeComparison(origin:Origin, build:Build) {
  return {origin, ...values(build)};
}

function Calculation({draft, assembled, ruleState}:Build) {
  const {hp, ac, speed, skills} = values({draft, assembled, ruleState});
  const context = buildCharacterContext(ruleState, draft, [], assembled.klass);
  const runtime = forgeToRuntimeState(runtimeSeedFromSavePayload({name:draft.name, max_hp:ruleState.maxHP}));
  const passives = collectPassiveMechanics(assembled, draft.resolvedChoices);
  const levels = draftClassLevels(draft);
  const classes = assembled.classes ?? (assembled.klass ? [assembled.klass] : []);
  const hitPoints = breakdownValue('max_hp', context, runtime, passives);
  const defense = breakdownValue('ac', context, runtime, passives);
  const movement = breakdownValue('speed', context, runtime, passives);
  // The sheet's generic HP breakdown assumes a single Hit Die. For multiclass
  // or unmatched sources show only verified inputs and the resolved total.
  return <div className="forge-build-details">
    {hp != null && (classes.length === 1 && hitPoints.value === hp
      ? <ValueBreakdownPanel label={`Максимум хитов · ${assembled.klass?.name}`} breakdown={hitPoints}/>
      : <p>Максимум хитов {hp}. {classes.map(row => `${row.name} · ${levels[row.id]} ур. ${row.hit_die ?? ''}`).join(', ')}. Модификатор Телосложения {signed(ruleState.abilityMods.con)}.</p>)}
    {ac != null && (defense.value === ac
      ? <ValueBreakdownPanel label="КД без экипировки" breakdown={defense}/>
      : <p>КД без экипировки {ac} с учётом постоянных способностей.</p>)}
    {speed != null && assembled.race && (movement.value === speed && ruleState.baseSpeed === assembled.race.speed
      ? <ValueBreakdownPanel label={`Скорость, фт. · ${assembled.race.name}`} breakdown={movement}/>
      : <p>Скорость {speed} фт. с учётом особенностей персонажа. {assembled.race.name}{assembled.race.speed != null && ` · базовая скорость ${assembled.race.speed} фт.`}</p>)}
    {skills.length > 0 && <div>
      <h4>Владение навыками</h4>
      <dl className="forge-build-skills">{skills.map(skill => {
        const grants = ruleState.appliedGrants.filter(grant => grant.kind === 'skill' && grant.value === skill);
        const assigned = draft.abilities[SKILL_ABILITY[skill] as keyof typeof draft.abilities] != null;
        const bonus = ruleState.skillBonuses[skill];
        return <div key={skill}>
          <dt>{labelOf(SKILLS,skill)} {assigned && bonus != null && <b>{bonus >= 0 ? '+' : ''}{bonus}</b>}</dt>
          <dd>{grants.map(grant => <span key={grant.id}>{grant.mode === 'expertise' && 'Экспертиза · '}{grant.source.name}</span>)}</dd>
        </div>;
      })}</dl>
    </div>}
    <p>Мастерство +{ruleState.proficiencyBonus} · {draft.level} ур.</p>
  </div>;
}

export default function ForgeBuildSummary({draft, assembled, ruleState, ready, comparison}: Build & {
  ready:boolean; comparison?:ReturnType<typeof forgeComparison>;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!draft.raceId && !draft.classId && !draft.backgroundId && !ABILITY_KEYS.some(key=>draft.abilities[key] != null)) return null;
  if (!ready) return <div className="forge-build" aria-busy="true">Обновляем расчёт…</div>;
  const current = values({draft, assembled, ruleState});
  const previous = comparison && draft[comparison.origin] ? comparison : undefined;
  const stats = [
    {key:'hp', label:'Макс. хиты', icon:Heart},
    {key:'ac', label:'КД', icon:Shield},
    {key:'speed', label:'Скорость', icon:Footprints},
  ] as const;
  const added = previous ? current.skills.filter(skill=>!previous.skills.includes(skill)) : [];
  const removed = previous ? previous.skills.filter(skill=>!current.skills.includes(skill)) : [];
  const bonuses = draft.backgroundId ? ABILITY_KEYS.filter(key=>bonusOf(draft.abilityBonuses,key)) : [];
  return <section className="forge-build" aria-label="Расчёт персонажа">
    <div aria-live="polite" aria-atomic="true">
      <dl className="forge-build-stats">{stats.map(({key,label,icon:Icon})=>{
        const value = current[key], before = previous?.[key];
        const change = value != null && before != null ? value - before : 0;
        return <div key={key}>
          <dt><Icon size={14} aria-hidden="true"/>{label}</dt>
          <dd>{value ?? '—'}{key === 'speed' && value != null && <small> фт.</small>}
            {change !== 0 && <small className={change > 0 ? 'gain' : 'loss'}> ({signed(change)})</small>}
          </dd>
        </div>;
      })}</dl>
      {bonuses.length > 0 && <p>{assembled.background?.name} · {bonuses.map(key=>`${ABILITY_LABEL_RU[key]} +${bonusOf(draft.abilityBonuses,key)}`).join(', ')}</p>}
      {added.length > 0 && <p className="gain">Новые навыки · {added.map(skill=>labelOf(SKILLS,skill)).join(', ')}</p>}
      {removed.length > 0 && <p className="loss">Утраченные навыки · {removed.map(skill=>labelOf(SKILLS,skill)).join(', ')}</p>}
    </div>
    <p>{current.hp == null ? draft.classId ? 'Для расчёта хитов задайте Телосложение.' : 'Хиты зависят от класса и Телосложения.' : ''}
      {current.ac != null && ' КД указан без экипировки.'}</p>
    <button type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      Расчёт и навыки ({current.skills.length}) <ChevronDown size={16} aria-hidden="true"/>
    </button>
    {expanded && <Calculation draft={draft} assembled={assembled} ruleState={ruleState}/>}
  </section>;
}
