package main

import (
	"net/http"
	"reflect"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

func validEncounterLedger(value JSONMap) bool {
	if !boundedJSONInteger(value["schemaVersion"], 1, 1) {
		return false
	}
	list := func(raw interface{}) bool {
		rows, ok := raw.([]interface{})
		if !ok {
			return false
		}
		for _, id := range rows {
			if !boundedString(id, true, 4096) {
				return false
			}
		}
		return true
	}
	if !list(value["firedThisTurn"]) || !list(value["firedThisRest"]) {
		return false
	}
	if raw, present := value["encounterActive"]; present {
		if _, ok := raw.(bool); !ok {
			return false
		}
	}
	if raw, present := value["turnMovementFt"]; present {
		if n, ok := raw.(float64); !ok || n < 0 {
			return false
		}
	}
	if raw, present := value["firedByPeriod"]; present {
		periods, ok := raw.(map[string]interface{})
		if !ok {
			return false
		}
		for _, ids := range periods {
			if !list(ids) {
				return false
			}
		}
	}
	if raw, present := value["eventOccurrences"]; present {
		rows, ok := raw.(map[string]interface{})
		if !ok {
			return false
		}
		for id, item := range rows {
			entry, _ := item.(map[string]interface{})
			if id == "" || !boundedJSONInteger(entry["count"], 0, 9007199254740991) {
				return false
			}
			switch entry["period"] {
			case "turn", "round", "encounter", "short_rest", "long_rest", "lifetime":
			default:
				return false
			}
			if last, present := entry["lastEventId"]; present && !boundedString(last, true, 4096) {
				return false
			}
		}
	}
	return true
}

// A manual encounter relays a player's computed result. It does not hand the
// caller ownership of a foreign sheet or accept arbitrary runtime patches.
// Consume one identified prompt under the room lock, retaining its neighbours.
// Costs and trigger usage use compare-and-swap against the locked character.
func resolveEncounterDecision(tx *gorm.DB, caller uuid.UUID, combatants []map[string]interface{}, actors map[string]encounterActorAccess, characters map[uuid.UUID]CharacterV3, req *ApplyRequest) error {
	d := req.Decision
	if d == nil {
		return nil
	}
	bad := &encounterAccessError{Status: http.StatusBadRequest, Code: "invalid_encounter_decision", Message: "Проверьте параметры решения."}
	stale := &encounterAccessError{Status: http.StatusConflict, Code: "encounter_decision_conflict", Message: "Решение или ресурсы изменились. Обновите лист."}
	actor := actors[d.ActorID]
	if !actor.IsCharacter || actor.ControllerUserID != caller {
		return &encounterAccessError{Status: http.StatusForbidden, Message: "Решение принимает владелец персонажа."}
	}
	if len(req.Patches) > 1 || len(req.Remove)+len(req.Add)+len(req.Events) > 0 || req.Round != nil || req.ActiveIndex != nil || req.RevokeUserID != nil || req.AssignCreature != nil ||
		(d.Field != "pendingSaves" && d.Field != "pendingAttacks") || !boundedString(d.PendingID, true, 255) {
		return bad
	}
	for _, entry := range req.Log {
		if entry.Payload != nil && entry.TargetCharacterID != actor.CharacterID.String() {
			return bad
		}
	}
	var queue []interface{}
	for _, row := range combatants {
		if row["actorId"] == d.ActorID {
			queue, _ = row[d.Field].([]interface{})
			break
		}
	}
	remaining := make([]interface{}, 0, len(queue))
	for _, raw := range queue {
		item, _ := raw.(map[string]interface{})
		if item["id"] != d.PendingID {
			remaining = append(remaining, raw)
		}
	}
	if len(remaining) != len(queue)-1 {
		return stale
	}
	if len(req.Patches) == 0 {
		req.Patches = []CombatantPatch{{ActorID: d.ActorID, Set: JSONMap{}}}
	}
	p := req.Patches[0]
	if p.ActorID != d.ActorID || p.Set == nil {
		return bad
	}
	for field := range p.Set {
		if field != "hp" && field != "temp" && field != "activeEffects" {
			return bad
		}
	}
	p.Set[d.Field] = remaining
	if len(d.Costs) == 0 && d.Ledger == nil {
		return nil
	}
	// A paid reaction also changes the projected sheet. Its revision is
	// advanced once in syncCombatantsToCharacters, after writing these costs.
	if d.Field != "pendingAttacks" || len(p.Set) < 2 || len(d.Costs) > maxEncounterRuntimeRows {
		return bad
	}
	ch := characters[actor.CharacterID]
	if ch.CharacterType == "dungeon_crawl" || characterSaleCombatActive(ch.TurnState) {
		return stale
	}
	updates := map[string]interface{}{}
	if len(d.Costs) > 0 {
		resources := JSONMap{}
		if ch.Resources != nil {
			resources = *ch.Resources
		}
		for key, cost := range d.Costs {
			if len(key) > 255 || strings.TrimSpace(key) == "" || cost.Before > maxEncounterRuntimeValue || cost.After < 0 || cost.After >= cost.Before {
				return bad
			}
			current, ok := resources[key]
			if !ok && key == "reaction" {
				current = 1
			}
			if !boundedJSONInteger(current, int64(cost.Before), int64(cost.Before)) {
				return stale
			}
			resources[key] = cost.After
		}
		updates["resources"] = &resources
	}
	if d.Ledger != nil {
		const key = "rules_engine_runtime_v1"
		turn := JSONMap{}
		if ch.TurnState != nil {
			turn = *ch.TurnState
		}
		if !reflect.DeepEqual(turn[key], jsonCompatible(d.PreviousLedger)) {
			return stale
		}
		if !validEncounterLedger(d.Ledger) {
			return bad
		}
		turn[key] = d.Ledger
		if validateRuntimeCommandMap("turn_state", &turn) != nil {
			return bad
		}
		updates["turn_state"] = &turn
	}
	r := tx.Model(&CharacterV3{}).Where("id = ? AND user_id = ?", actor.CharacterID, caller).Updates(updates)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return stale
	}
	return nil
}
