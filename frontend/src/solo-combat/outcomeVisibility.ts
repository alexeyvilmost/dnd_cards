import type { SoloCombatState } from './types';

interface OutcomeVisibilityState {
  outcome: SoloCombatState['outcome'];
  pendingDeathSave?: SoloCombatState['pendingDeathSave'];
  pendingTriggeredAction?: SoloCombatState['pendingTriggeredAction'];
  pendingTurnStartGrappleDamage?: SoloCombatState['pendingTurnStartGrappleDamage'];
  pendingAlertSwapActorIds?: SoloCombatState['pendingAlertSwapActorIds'];
  pendingInterception?: SoloCombatState['pendingInterception'];
  pendingD20Interrupt?: SoloCombatState['pendingD20Interrupt'];
  pendingAdditionalMovement?: SoloCombatState['pendingAdditionalMovement'];
  pendingCombatAreaTriggers?: SoloCombatState['pendingCombatAreaTriggers'];
  pendingCombatAreaTurnContinuation?: SoloCombatState['pendingCombatAreaTurnContinuation'];
  world: Pick<SoloCombatState['world'], 'pendingResolution'>;
}

/** Keep the result overlay behind every decision that still belongs to the combat. */
export function shouldShowSoloCombatOutcome(state: OutcomeVisibilityState): boolean {
  return state.outcome !== 'active'
    && !state.pendingDeathSave
    && !state.world.pendingResolution
    && !state.pendingTriggeredAction
    && !state.pendingTurnStartGrappleDamage
    && !state.pendingAlertSwapActorIds?.length
    && !state.pendingInterception
    && !state.pendingD20Interrupt
    && !state.pendingAdditionalMovement
    && !state.pendingCombatAreaTriggers?.length
    && !state.pendingCombatAreaTurnContinuation;
}
