package main

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

func encounterSummonOwner(row map[string]any) string {
	info, _ := combatWireMap(row["summon"])
	owner, _ := info["characterId"].(string)
	return owner
}

type summonWorker func(*gorm.DB, CharacterV3, JSONMap) (*roguelikeWorkerResult, error)

func loadEncounterSummons(tx *gorm.DB, hero CharacterV3, input JSONMap) (*roguelikeWorkerResult, error) {
	client := inventoryClient()
	ctx, cancel := context.WithTimeout(tx.Statement.Context, 10*time.Second)
	defer cancel()
	hero.Notes, hero.Description = "", ""
	// Familiar forms use their own immutable rules-core catalog. Only a
	// newly entered spell summon needs a lookup of the actor's real grants.
	var result *roguelikeWorkerResult
	var err error
	if input["checkSources"] == true {
		result, _, err = prepareCharacterWorker(ctx, tx.WithContext(ctx), client, "/encounter-summons", hero.UserID, hero, input)
	} else {
		input["character"] = hero
		result, err = client.call(ctx, "/encounter-summons", JSONMap{"input": input})
	}
	if err != nil {
		return nil, &encounterAccessError{Status: 422, Message: "Не удалось проверить призыв. Обновите лист и проверьте действие, которым призвано существо."}
	}
	return result, nil
}

const encounterWorldKey = "canonical_rules_world_v1"

// Compatibility PATCH cannot bypass room ownership or overwrite a companion
// after its controller has changed HP. Ordinary unrelated edits can continue.
func changesLinkedCompanions(ch CharacterV3, turn *JSONMap) bool {
	if ch.CurrentEncounterID == nil || turn == nil {
		return false
	}
	next := ch
	next.TurnState = turn
	before, _ := encounterCompanions(ch)
	after, _ := encounterCompanions(next)
	if !before && !after {
		return false
	}
	if ch.TurnState == nil {
		return true
	}
	return !reflect.DeepEqual((*ch.TurnState)[encounterWorldKey], (*turn)[encounterWorldKey])
}

func encounterCompanions(ch CharacterV3) (present, owned bool) {
	if ch.TurnState == nil {
		return
	}
	envelope, _ := combatWireMap((*ch.TurnState)[encounterWorldKey])
	world, _ := combatWireMap(envelope["world"])
	actors, _ := combatWireMap(world["actors"])
	for _, value := range actors {
		actor, _ := combatWireMap(value)
		if actor["kind"] != "summonedActor" {
			continue
		}
		if s, _ := combatWireMap(actor["ownedSummon"]); s["ownerActorId"] == ch.ID.String() {
			return true, true
		}
		if f, _ := combatWireMap(actor["familiarState"]); f["ownerActorId"] == ch.ID.String() && f["presence"] == "present" {
			present = true
		}
	}
	return
}

// Keep the relative order of the pre-existing queue. A familiar rolls its own
// initiative, other summons join their owner's block. Unscored entries retain
// manual order; their relative placement does not imply a new hero roll.
func orderEncounterCompanions(rows []map[string]any) []string {
	heads := []map[string]any{}
	children := map[string][]string{}
	for _, row := range rows {
		info, _ := combatWireMap(row["summon"])
		owner, _ := info["ownerActorId"].(string)
		if owner == "" {
			heads = append(heads, row)
			continue
		}
		if info["kind"] == "familiar" {
			initiative, _ := numberFromJSON(row["initiative"])
			pos := len(heads)
			for i, head := range heads {
				score, ok := numberFromJSON(head["initiative"])
				if ok && score < initiative {
					pos = i
					break
				}
			}
			heads = slices.Insert(heads, pos, row)
		} else {
			children[owner] = append(children[owner], row["actorId"].(string))
		}
	}
	result := make([]string, 0, len(rows))
	for _, row := range heads {
		id := row["actorId"].(string)
		result = append(result, id)
		result = append(result, children[id]...)
	}
	return result
}

// A sheet command, combatant patch, or roster transition must all produce the
// same durable projection. Reads are under the existing room/character locks.
func reconcileEncounterSummons(tx *gorm.DB, room *Encounter, state JSONMap, rows []map[string]any, characters map[uuid.UUID]CharacterV3, req *ApplyRequest, worker summonWorker) error {
	patches := map[string]JSONMap{}
	for _, patch := range req.Patches {
		if patches[patch.ActorID] == nil {
			patches[patch.ActorID] = JSONMap{}
		}
		for k, v := range patch.Set {
			patches[patch.ActorID][k] = v
		}
	}
	if req.Sheet != nil && req.Sheet.Patch.TurnState != nil {
		id := req.Sheet.CharacterID
		var saved CharacterV3
		if err := tx.Where("id = ? AND current_encounter_id = ?", id, room.ID).First(&saved).Error; err != nil {
			return err
		}
		characters[id] = saved
	}
	lastRound, _ := numberFromJSON(state["round"])
	round := max(1, lastRound)
	if req.Round != nil {
		round = *req.Round
	}
	initial, _ := numberFromJSON(state["activeIndex"])
	active := initial
	if req.ActiveIndex != nil {
		active = *req.ActiveIndex
	}
	byOwner := map[string][]map[string]any{}
	queue := []string{}
	for _, row := range slices.Concat(rows, req.Add) {
		if owner := encounterSummonOwner(row); owner != "" {
			byOwner[owner] = append(byOwner[owner], row)
		}
		if id, _ := row["actorId"].(string); !slices.Contains(req.Remove, id) {
			queue = append(queue, id)
		}
	}
	started := ""
	if req.ActiveIndex != nil && active >= 0 && active < len(queue) && len(req.Remove) == 0 && (active != initial || req.Round != nil && round > lastRound) {
		started = queue[active]
	}
	changed := false
	for _, owner := range slices.Concat(rows, req.Add) {
		cid, ok := owner["characterId"].(string)
		if !ok {
			continue
		}
		id, _ := uuid.Parse(cid)
		hero := characters[id]
		aid := owner["actorId"].(string)
		previous := byOwner[cid]
		leaving := slices.Contains(req.Remove, aid)
		present, owned := encounterCompanions(hero)
		if !present && len(previous) == 0 {
			continue
		}
		old := map[string]map[string]any{}
		snapshots := []JSONMap{}
		checked := req.Sheet != nil && req.Sheet.CharacterID == id || req.Interaction != nil && req.Interaction.Kind == "accept"
		needs := checked || len(previous) == 0 || !present
		if patches[aid]["hp"] != nil || patches[aid]["activeEffects"] != nil {
			needs = true
		}
		for _, row := range previous {
			summon, _ := combatWireMap(row["summon"])
			key, _ := summon["key"].(string)
			actor := row["actorId"].(string)
			old[key] = row
			snap := JSONMap{"key": key, "round": summon["round"], "initiative": row["initiative"]}
			snap["before"] = JSONMap{"kind": summon["kind"], "name": row["name"], "ac": row["ac"], "maxHp": row["maxHp"], "duration": summon["duration"], "rounds": summon["rounds"], "hp": row["hp"], "temp": row["temp"], "activeEffects": row["activeEffects"]}
			if summon["kind"] == "familiar" && (started == actor || started == aid) {
				snap["firstTurn"] = started == actor
				snap["ownerTurn"] = started == aid
				needs = true
			}
			if slices.Contains(req.Remove, actor) {
				snap["removed"] = true
				needs = true
			}
			if age, ok := numberFromJSON(summon["round"]); ok && round > age && summon["duration"] == "rounds" {
				needs = true
			}
			for _, k := range []string{"hp", "temp", "activeEffects"} {
				if v, ok := patches[actor][k]; ok {
					snap[k] = v
					needs = true
				}
			}
			snapshots = append(snapshots, snap)
		}
		if !needs && !leaving {
			continue
		}
		emitted := map[string]bool{}
		if present && !leaving {
			seed, err := newRoguelikeSeed()
			if err != nil {
				return err
			}
			input := JSONMap{"seed": seed, "round": round, "previous": snapshots, "hp": owner["hp"], "activeEffects": owner["activeEffects"], "checkSources": owned && (len(previous) == 0 || checked)}
			for _, key := range []string{"hp", "activeEffects"} {
				if value, ok := patches[aid][key]; ok {
					input[key] = value
				}
			}
			result, err := worker(tx, hero, input)
			if err != nil {
				return err
			}
			companions, ok := result.Public["companions"].([]any)
			if !ok || len(companions) > 16 {
				return fmt.Errorf("invalid summons projection")
			}
			for _, value := range companions {
				row, _ := combatWireMap(value)
				key, _ := row["key"].(string)
				if key == "" || emitted[key] || !boundedString(row["name"], true, 500) || !boundedJSONInteger(row["ac"], 0, maxEncounterRuntimeValue) || !boundedJSONInteger(row["maxHp"], 1, maxEncounterRuntimeValue) || !boundedJSONInteger(row["hp"], 1, maxEncounterRuntimeValue) || !boundedJSONInteger(row["temp"], 0, maxEncounterRuntimeValue) || !validEncounterRuntimeRows("activeEffects", row["activeEffects"]) {
					return fmt.Errorf("invalid summon data")
				}
				emitted[key] = true
				info := JSONMap{"ownerActorId": aid, "characterId": cid, "key": key, "kind": row["kind"], "duration": row["duration"]}
				if row["rounds"] != nil {
					info["rounds"] = row["rounds"]
					info["round"] = round
				}
				if row["modifier"] != nil {
					info["modifier"] = row["modifier"]
				}
				set := JSONMap{"summon": info}
				for _, k := range []string{"name", "ac", "hp", "maxHp", "temp", "activeEffects", "initiative"} {
					if v, ok := row[k]; ok {
						set[k] = v
					}
				}
				if prev := old[key]; prev != nil {
					req.Patches = append(req.Patches, CombatantPatch{ActorID: prev["actorId"].(string), Set: set})
					continue
				}
				set["actorId"] = uuid.NewString()
				set["isMonster"] = true
				if hero.UserID != room.OwnerUserID {
					set["controlSource"] = "manual-v1"
					set["controllerUserId"] = hero.UserID.String()
				}
				req.Add = append(req.Add, set)
				req.Log = append(req.Log, BattleLogEntry{Message: fmt.Sprintf("%s · %s присоединяется к бою", hero.Name, row["name"])})
				changed = true
			}
			if updated, ok := combatWireMap(result.Patch["world"]); ok {
				if err := saveEncounterSummonWorld(tx, hero, room.ID, aid, updated, patches[aid], req); err != nil {
					return err
				}
			}
		}
		for key, prev := range old {
			if emitted[key] {
				continue
			}
			actor := prev["actorId"].(string)
			if !slices.Contains(req.Remove, actor) {
				req.Remove = append(req.Remove, actor)
			}
			req.Log = append(req.Log, BattleLogEntry{Message: fmt.Sprintf("%s · %s покидает бой", hero.Name, prev["name"])})
			changed = true
		}
	}
	if changed {
		remaining := []map[string]any{}
		for _, row := range slices.Concat(rows, req.Add) {
			if !slices.Contains(req.Remove, row["actorId"].(string)) {
				remaining = append(remaining, row)
			}
		}
		req.summonOrder = orderEncounterCompanions(remaining)
		if len(req.summonOrder) != len(remaining) {
			return fmt.Errorf("incomplete summon order")
		}
		next := 0
		for i := range queue {
			if pos := slices.Index(req.summonOrder, queue[(active+i)%len(queue)]); pos >= 0 {
				next = pos
				break
			}
		}
		req.ActiveIndex = &next
	}
	return nil
}

func saveEncounterSummonWorld(tx *gorm.DB, hero CharacterV3, room uuid.UUID, actor string, world map[string]any, fields JSONMap, req *ApplyRequest) error {
	// Merge only the owner's canonical cache. A concurrent temp-HP or reaction
	// command may have written other turn-state fields earlier in this txn.
	encoded, err := json.Marshal(world)
	if err != nil {
		return err
	}
	updates := map[string]any{"turn_state": gorm.Expr("jsonb_set(turn_state, '{canonical_rules_world_v1,world}', ?::jsonb, false)", string(encoded))}
	if fields["hp"] == nil && fields["temp"] == nil && fields["activeEffects"] == nil {
		// Force subscribed sheets to reload the committed private revision,
		// without leaking any turn_state through the event payload.
		req.Patches = append(req.Patches, CombatantPatch{ActorID: actor, Set: JSONMap{}})
		if hero.CurrentEncounterID != nil {
			updates["runtime_revision"] = gorm.Expr("runtime_revision+1")
		}
	}
	result := tx.Model(&CharacterV3{}).Where("id = ? AND user_id = ? AND runtime_revision = ? AND (current_encounter_id IS NULL OR current_encounter_id = ?)", hero.ID, hero.UserID, hero.RuntimeRevision, room).Updates(updates)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return &encounterAccessError{Status: 409, Message: "Лист призывателя изменился. Обновите бой."}
	}
	return nil
}
