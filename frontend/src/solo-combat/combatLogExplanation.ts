import {conditionLabel} from '../engine/conditions';
import {abilityFullRu} from '../engine/describeMechanics';
import {activeEffectDurationLabel} from '../engine/effects';
import {describeResource} from '../engine/events';
import type {RollLog, RollModifier} from '../mvp/contracts';
import {getDamageLabel} from '../utils/damageTypes';
import type {CombatLogEntry, CombatLogEventRecord} from './types';

export interface CombatLogFact {
  label: string;
  value: string;
}

const outcomes = {
  hit:'Попадание', miss:'Промах', crit:'Критическое попадание', crit_miss:'Критический промах',
  success:'Успех', fail:'Провал',
};
const adjustments = {immunity:'Иммунитет', resistance:'Сопротивление', vulnerability:'Уязвимость'};
const cover = {half:'Половинное', three_quarters:'На три четверти', total:'Полное'};

function modifierFact(modifier: RollModifier): CombatLogFact {
  const reason = modifier.reason && modifier.reason !== modifier.source ? ` · ${modifier.reason}` : '';
  return {label: modifier.source + reason, value: `${modifier.value > 0 ? '+' : ''}${modifier.value}`};
}

function rollFacts(roll: RollLog, provisional: boolean): CombatLogFact[] {
  const facts: CombatLogFact[] = [];
  if (roll.advantage === 'advantage') facts.push({label:'Бросок',value:'С преимуществом'});
  if (roll.advantage === 'disadvantage') facts.push({label:'Бросок',value:'С помехой'});
  facts.push(...roll.modifiers.map(modifierFact));
  facts.push({label:'Сумма броска',value:String(roll.total)});
  if (roll.target) {
    const ac = roll.target.type === 'ac';
    const breakdown = roll.target.breakdown;
    facts.push({label:ac ? 'КД цели' : 'Сложность',value:String(roll.target.value)});
    if (breakdown?.selectedMethod) {
      const {name,reason} = breakdown.selectedMethod;
      facts.push({label:'Способ расчёта',value:[name,reason].filter(Boolean).join(' · ')});
    }
    if (breakdown) facts.push(...breakdown.parts.map(modifierFact));
    else if (ac) facts.push({label:'Состав КД',value:'Не сохранён для этого броска'});
  }
  if (provisional) facts.push({label:'Этап',value:'До реакции, исход ещё не определён'});
  else {
    if (roll.automaticHit) facts.push({label:'Автопопадание',value:roll.automaticHit.reason});
    if (roll.outcomeOverride) facts.push({label:'Особое правило',value:outcomes[roll.outcomeOverride.outcome]});
    if (roll.outcome) facts.push({label:'Исход',value:outcomes[roll.outcome]});
  }
  return facts;
}

/** Presentation only. Never reconstruct a saved roll from the current actor,
 * equipment, active effects or catalog. Legacy events simply expose fewer rows. */
export function combatLogExplanation(entry: CombatLogEntry, record: CombatLogEventRecord): CombatLogFact[] {
  const event = record.event;
  const facts: CombatLogFact[] = [];
  const add = (label: string, value: string | number) => facts.push({label, value:String(value)});
  const name = (id: string) => entry.actorNames?.[id];
  const targets = record.targetIds.length ? record.targetIds : [record.actorId];
  const savedEffects = (entry.records ?? []).flatMap(row => targets.includes(row.actorId)
    ? row.runtimePatch?.activeEffects ?? [] : []);
  const sources = (ids: string[]) => ids.map(id => {
    const effect = savedEffects.find(row => row.id === id || row.entityRef?.id === id);
    return effect?.name ?? name(id) ?? id;
  }).join(', ');
  if (record.spell) {
    const {castLevel,baseLevel} = record.spell;
    add('Заклинание',castLevel === 0 ? 'Заговор' : castLevel === baseLevel
      ? `${castLevel} круг` : `${baseLevel} круг → ${castLevel} круг`);
  }
  if (!event) return facts;
  if ('source' in event && event.source) add('Источник',event.source);
  if ('roll' in event && event.roll) {
    const provisional = event.type === 'roll' && event.label === 'Атака — до реакции';
    const spatial = record.facts?.spatial && typeof record.facts.spatial === 'object'
      ? record.facts.spatial as Record<string,unknown> : record.facts;
    if (event.type === 'roll' && event.roll.kind === 'save') {
      const roller = name(event.label === 'Спасбросок' && record.targetIds.length ? record.targetIds[0] : record.actorId);
      if (roller) add('Бросает',roller);
      if (event.label !== 'Спасбросок') add('Проверка',event.label);
    }
    if (typeof spatial?.distanceFt === 'number') add('Дистанция',`${spatial.distanceFt} фт.`);
    if (spatial?.cover === 'half' || spatial?.cover === 'three_quarters' || spatial?.cover === 'total') {
      add('Укрытие',cover[spatial.cover]);
    }
    facts.push(...rollFacts(event.roll,provisional));
    if (!provisional && event.roll.automaticHit?.sourceEntityIds.length) {
      add('Основание', sources(event.roll.automaticHit.sourceEntityIds));
    }
  }
  if (event.type === 'damage') {
    const {calculation,saveFacts} = event;
    if (saveFacts) {
      add(`Спасбросок · ${abilityFullRu(saveFacts.saveAbility)}`,saveFacts.saveOutcome === 'success' ? 'Успех' : 'Провал');
      if (saveFacts.saveDamage === 'half') add('При успехе','Половина урона');
    }
    if (calculation) {
      add('До применения защиты',calculation.beforeResistance);
      for (const rule of calculation.adjustments) {
        add(adjustments[rule.level],sources(rule.sourceEntityIds) || getDamageLabel(event.damageType));
      }
      if (calculation.maximumDamage !== undefined) add('Предел урона',calculation.maximumDamage);
      if (calculation.transferredDamage !== undefined) add('Передано другой цели',calculation.transferredDamage);
    }
    add(`Урон · ${getDamageLabel(event.damageType)}`,event.amount);
  }
  if (event.type === 'narrative' && event.damageAdjustment) {
    const rule = event.damageAdjustment;
    add(adjustments[rule.adjustment],`${rule.before} → ${rule.after}`);
    if (rule.sourceEntityIds.length) add('Источник',sources(rule.sourceEntityIds));
  }
  if (event.type === 'damage_reduction') {
    if (event.sourceEntityIds?.length) add('Основание',sources(event.sourceEntityIds));
    add('Снижение урона',event.amount);
  }
  if (event.type === 'healing') add('Восстановлено хитов',event.amount);
  if (event.type === 'effect_applied') {
    const matches = savedEffects.filter(row => row.name === event.name);
    const effect = matches.length === 1 ? matches[0] : undefined;
    if (event.sourceAction) add('Действие',event.sourceAction);
    if (effect?.source && effect.source !== event.sourceAction && effect.source !== event.source) add('Источник эффекта',effect.source);
    if (effect?.sourceId && name(effect.sourceId)) add('Наложил',name(effect.sourceId)!);
    if (effect && (effect.roundsLeft != null || effect.expiry || effect.sourceTurnExpiry)) {
      add('Длительность',activeEffectDurationLabel(effect));
    }
  }
  if (event.type === 'condition_immune') {
    add('Иммунитет к состоянию',conditionLabel(event.condition));
    if (event.sourceEntityIds.length) add('Источник иммунитета',sources(event.sourceEntityIds));
  }
  if (event.type === 'resource_spent' || event.type === 'resource_restored') {
    const spent = event.type === 'resource_spent';
    add(describeResource(event.resource),`${spent ? '−' : '+'}${event.amount}`);
    add('Осталось',spent ? event.remaining : event.current);
  }
  return facts;
}
