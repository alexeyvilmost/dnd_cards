import type {RoguelikeCombatIntent} from '../roguelike/combatWorker';
import type {WorldObjectState} from '../rules-core/worldObjects';
import {approachAndExecuteCombatAction, autoResolveSystemDecisions, executeCombatAction,
  executeCombatTouchSpellThroughFamiliar} from './engine';
import type {SoloCombatState} from './types';

type SelectedIntent = Extract<RoguelikeCombatIntent, {type:'action' | 'approach_action' | 'familiar_touch'}>;
export interface SelectedAction {
  intent: SelectedIntent;
  scenarioObjects?: WorldObjectState[];
}

/** Both the hotbar and a local retry submit the same declaration to the engine. */
export function executeSelectedAction(state: SoloCombatState, {intent, scenarioObjects}: SelectedAction, rng = Math.random) {
  const next = intent.type === 'action'
    ? executeCombatAction({...intent, state, rng, scenarioObjects})
    : intent.type === 'approach_action'
      ? approachAndExecuteCombatAction({...intent, state, rng})
      : executeCombatTouchSpellThroughFamiliar({state, rng, ownerActorId:intent.actorId, actionId:intent.spellActionId,
        targetActorId:intent.targetActorId, choices:intent.choices, familiarActorId:intent.familiarActorId});
  return autoResolveSystemDecisions(next, rng);
}
