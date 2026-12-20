package main

import (
	"github.com/google/uuid"
	"testing"
)

func TestTrustedCombatConclusionRejectsPending(t *testing.T) {
	for _, held := range []JSONMap{
		{"world": JSONMap{"pendingResolution": JSONMap{}}}, {"pendingDeathSave": JSONMap{"phase": "rolled"}},
		{"pendingD20Interrupt": true}, {"pendingInterception": true}, {"pendingTriggeredAction": true},
		{"pendingTurnStartGrappleDamage": true}, {"pendingAdditionalMovement": true}, {"pendingCombatAreaTurnContinuation": true},
		{"pendingCombatAreaTriggers": []any{1}}, {"pendingAlertSwapActorIds": []any{"actor"}}, {"outcomeFinalized": false},
	} {
		for _, outcome := range []string{"victory", "defeat"} {
			held["outcome"] = outcome
			run := RoguelikeRun{Status: RoguelikeStatusActive, Phase: RoguelikePhaseCombat, CombatEnvelope: JSONMap{"state": held}}
			if err := completeRoguelikeEncounter(nil, &run); err == nil {
				t.Fatal("accepted pending", held)
			}
			applyTrustedCombatConclusion(&run)
			if run.Status != RoguelikeStatusActive || run.EncountersWon != 0 || run.LastReward != nil {
				t.Fatal("mutated result", held)
			}
		}
	}
	if roguelikeDecisionPending(JSONMap{"pendingAlertSwapActorIds": []any{}, "world": JSONMap{"pendingResolution": nil}}) {
		t.Fatal("blocked historical frame")
	}
}

func TestRoguelikeStatsCountCommittedLogOnceOverWindow(t *testing.T) {
	actor := uuid.New()
	run := RoguelikeRun{CharacterID: actor, JourneyPrivate: JSONMap{"other": "untouched"}}
	rows := []any{}
	entry := func(index, amount int) JSONMap {
		return JSONMap{"sequence": index, "records": []any{
			JSONMap{"sourceActorId": actor.String(), "event": JSONMap{"type": "damage", "amount": amount}},
			JSONMap{"sourceActorId": actor.String(), "event": JSONMap{"type": "healing", "amount": 1}},
			JSONMap{"sourceActorId": "enemy", "event": JSONMap{"type": "damage", "amount": 100}},
		}}
	}
	for i := 1; i <= 180; i++ {
		rows = append(rows, entry(i, 2))
		if len(rows) > 80 {
			rows = rows[1:]
		}
		state := JSONMap{"log": rows, "world": JSONMap{"scene": JSONMap{"round": 15}}}
		recordRoguelikeStats(&run, state)
		recordRoguelikeStats(&run, state)
	}
	recordRoguelikeStats(&run, JSONMap{"log": []any{entry(181, 50)}, "pendingDeathSave": true})
	recordRoguelikeStats(&run, JSONMap{"log": []any{entry(181, 3)}})
	publishRoguelikeStats(&run)
	var reward struct {
		Combat combatTotals `json:"combat"`
	}
	if err := decodeJSONMap(run.LastReward, &reward); err != nil {
		t.Fatal(err)
	}
	if got := reward.Combat.ByMember[actor.String()]; got == nil || got.Damage != 363 || got.Healing != 181 || reward.Combat.Round != 15 {
		t.Fatalf("wrong stats %+v", got)
	}
	if len(run.JourneyPrivate) != 1 || run.JourneyPrivate["other"] != "untouched" {
		t.Fatal("private counter not cleared")
	}
	recordRoguelikeStats(&run, JSONMap{"log": rows, "world": JSONMap{"scene": JSONMap{"round": 12}}})
	publishRoguelikeStats(&run)
	combat, _ := combatWireMap(run.LastReward["combat"])
	if combat["by_member"] != nil {
		t.Fatal("represented tail as complete fight")
	}
}

func TestTrustedCombatConclusion(t *testing.T) {
	for _, tc := range []struct {
		name, outcome     string
		finalized, defeat bool
	}{
		{"held fatal save", "defeat", false, false},
		{"confirmed defeat", "defeat", true, true},
		{"victory still awaits reward", "victory", true, false},
		{"active", "active", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			run := RoguelikeRun{Status: RoguelikeStatusActive, Phase: RoguelikePhaseCombat,
				CombatEnvelope: JSONMap{"state": map[string]any{"outcome": tc.outcome, "outcomeFinalized": tc.finalized}}}
			applyTrustedCombatConclusion(&run)
			applyTrustedCombatConclusion(&run)
			if (run.Status == RoguelikeStatusDefeat) != tc.defeat || (run.Phase == RoguelikePhaseEnded) != tc.defeat {
				t.Fatalf("unexpected conclusion: %s/%s", run.Status, run.Phase)
			}
		})
	}
}
