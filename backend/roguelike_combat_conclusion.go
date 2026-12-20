package main

// Keep this list aligned with shouldShowSoloCombatOutcome and
// finalizeCombatOutcome. Legacy artifacts do not have outcomeFinalized.
func roguelikeDecisionPending(state map[string]any) bool {
	if flag, exists := state["outcomeFinalized"]; exists && flag != true {
		return true
	}
	world, _ := combatWireMap(state["world"])
	if world["pendingResolution"] != nil {
		return true
	}
	for _, field := range []string{"pendingDeathSave", "pendingTriggeredAction", "pendingTurnStartGrappleDamage",
		"pendingInterception", "pendingD20Interrupt", "pendingAdditionalMovement", "pendingCombatAreaTurnContinuation"} {
		if state[field] != nil {
			return true
		}
	}
	for _, field := range []string{"pendingAlertSwapActorIds", "pendingCombatAreaTriggers"} {
		if rows, ok := state[field].([]any); state[field] != nil && (!ok || len(rows) > 0) {
			return true
		}
	}
	return false
}

// Only the trusted worker can finalize a combat. Held death-save results must
// remain acknowledgeable; victory rewards still use complete_encounter.
func applyTrustedCombatConclusion(run *RoguelikeRun) {
	state, ok := combatWireMap(run.CombatEnvelope["state"])
	if !ok {
		return
	}
	recordRoguelikeStats(run, state)
	if state["outcomeFinalized"] != true || state["outcome"] != "defeat" || roguelikeDecisionPending(state) {
		return
	}
	publishRoguelikeStats(run)
	run.Status = RoguelikeStatusDefeat
	run.Phase = RoguelikePhaseEnded
}
