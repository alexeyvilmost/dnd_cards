import {drawDie, type DieAwareRandomSource} from '../engine/random';
import {finalizeCombatOutcome, resumePendingMovement} from './engine';
import {executeSelectedAction, type SelectedAction} from './selectedAction';
import {controlledCharacterIds, type SoloCombatState} from './types';

export interface LaboratoryDice {
  d20?: number;
  other?: 'min' | 'max';
}

export function laboratoryRandom({d20, other}: LaboratoryDice, random = Math.random) {
  if (d20 !== undefined && (!Number.isInteger(d20) || d20 < 1 || d20 > 20)) throw Error('Укажите результат к20 от 1 до 20.');
  const rng: DieAwareRandomSource = () => random();
  rng.rollDie = sides => {
    if (sides === 20) return d20 ?? drawDie(random, sides);
    return other === 'max' ? sides : other === 'min' ? 1 : drawDie(random, sides);
  };
  return rng;
}

export function performLaboratoryAction(state: SoloCombatState, command: SelectedAction, dice: LaboratoryDice) {
  const intent = command?.intent;
  if (!intent || !['action', 'approach_action', 'familiar_touch'].includes(intent.type)
    || !controlledCharacterIds(state).includes(intent.actorId)) throw Error('Не удалось прочитать действие героя.');
  const rng = laboratoryRandom(dice);
  const next = executeSelectedAction(state, command, rng);
  return finalizeCombatOutcome(resumePendingMovement(next, rng), rng);
}
