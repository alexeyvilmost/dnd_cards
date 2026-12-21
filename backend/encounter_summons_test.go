package main

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestEncounterSummonsOrderKeepsOwnersAndIgnoresForgedLinks(t *testing.T) {
	rows := []map[string]any{
		{"actorId": "knight", "initiative": 14},
		{"actorId": "mage", "initiative": 11},
		{"actorId": "enemy", "initiative": 7},
		{"actorId": "owl", "initiative": 13, "summon": JSONMap{"ownerActorId": "mage", "kind": "familiar"}},
		{"actorId": "spirit", "summon": JSONMap{"ownerActorId": "mage", "kind": "spell"}},
	}
	if order := orderEncounterCompanions(rows); !slices.Equal(order, []string{"knight", "owl", "mage", "spirit", "enemy"}) {
		t.Fatal(order)
	}
	forged := normalizeEncounterAdds(ApplyRequest{Add: []map[string]any{rows[3]}}, nil)
	if forged.Add[0]["summon"] != nil {
		t.Fatal("client supplied a summon")
	}
	var request ApplyRequest
	if err := json.Unmarshal([]byte("{\"summonOrder\":[\"test\"]}"), &request); err != nil || len(request.summonOrder) > 0 {
		t.Fatal("accepted client summonOrder")
	}
}

func TestEncounterSummonsImportTransferAndDeparture(t *testing.T) {
	owner, gm, friend, character := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	room := &Encounter{ID: uuid.New(), OwnerUserID: gm, MemberUserIDs: Properties{gm.String(), friend.String(), owner.String()}}
	hero := CharacterV3{ID: character, UserID: owner, Name: "Маг", TurnState: &JSONMap{
		encounterWorldKey: JSONMap{"world": JSONMap{"actors": JSONMap{"spirit": JSONMap{"kind": "summonedActor", "ownedSummon": JSONMap{"ownerActorId": character.String()}}}}},
	}}
	characters := map[uuid.UUID]CharacterV3{character: hero}
	rows := []map[string]any{{"actorId": "hero", "characterId": character.String(), "hp": 10, "initiative": 15}, {"actorId": "enemy", "initiative": 10}}
	state := JSONMap{"round": float64(1), "activeIndex": float64(1), "combatants": []any{rows[0], rows[1]}}
	req := ApplyRequest{}
	worker := func(_ *gorm.DB, ch CharacterV3, input JSONMap) (*roguelikeWorkerResult, error) {
		if ch.ID != hero.ID || input["hp"] != 10 || input["checkSources"] != true {
			t.Fatal("missing source checks")
		}
		row := map[string]any{"key": "hash", "kind": "spell", "name": "Дух", "ac": 12, "hp": 8, "maxHp": 8, "temp": 0, "activeEffects": []any{}, "duration": "concentration"}
		return &roguelikeWorkerResult{Public: JSONMap{"companions": []any{row}}}, nil
	}
	if err := reconcileEncounterSummons(nil, room, state, rows, characters, &req, worker); err != nil {
		t.Fatal(err)
	}
	if len(req.Add) != 1 || *req.ActiveIndex != 2 || opPayload(req)["summonOrder"] == nil {
		t.Fatal("active actor or order lost")
	}
	creature := req.Add[0]["actorId"].(string)
	state = applyOps(state, req)
	rows, _ = combatantMaps(state)
	if rows[1]["actorId"] != creature || encounterSummonOwner(rows[1]) != character.String() {
		t.Fatal("missing owner")
	}
	actors, err := actorAccessFromCombatants(rows, characters)
	if err != nil || actors[creature].ControllerUserID != owner {
		t.Fatal("owner control missing")
	}
	transfer := ApplyRequest{AssignCreature: &EncounterControl{ActorID: creature, ControllerUserID: &friend}}
	if expandEncounterControl(room, friend, state, actors, &transfer) == nil {
		t.Fatal("unauthorized transfer")
	}
	if err := expandEncounterControl(room, gm, state, actors, &transfer); err != nil {
		t.Fatal(err)
	}
	if err := reconcileEncounterSummons(nil, room, state, rows, characters, &transfer, nil); err != nil {
		t.Fatal(err)
	}
	state = applyOps(state, transfer)
	rows, _ = combatantMaps(state)
	actors, err = actorAccessFromCombatants(rows, characters)
	if err != nil || actors[creature].ControllerUserID != friend {
		t.Fatal("transfer lost")
	}
	revoke := ApplyRequest{RevokeUserID: &owner}
	if err := expandEncounterControl(room, gm, state, actors, &revoke); err != nil {
		t.Fatal(err)
	}
	if err := normalizeEncounterTurn(state, rows, &revoke); err != nil {
		t.Fatal(err)
	}
	if err := reconcileEncounterSummons(nil, room, state, rows, characters, &revoke, nil); err != nil {
		t.Fatal(err)
	}
	final, _ := combatantMaps(applyOps(state, revoke))
	if len(final) != 1 || final[0]["actorId"] != "enemy" || *revoke.ActiveIndex != 0 {
		t.Fatal("orphaned summon")
	}
}

func TestEncounterSummonsPrivateRevisionAndConflict(t *testing.T) {
	f := openEncounterTransactionFixture(t)
	if err := f.db.Exec("UPDATE characters_v3 SET turn_state=?::jsonb WHERE id=?", "{\"temp_hp\":2,\"private_note\":\"private-value\",\"canonical_rules_world_v1\":{\"world\":{}}}", f.characterID).Error; err != nil {
		t.Fatal(err)
	}
	var hero CharacterV3
	if err := f.db.First(&hero, "id=?", f.characterID).Error; err != nil {
		t.Fatal(err)
	}
	save := func(req *ApplyRequest) error {
		return f.db.Transaction(func(tx *gorm.DB) error {
			return saveEncounterSummonWorld(tx, hero, f.encounterID, "hero", map[string]any{"test": "private-summon-data"}, nil, req)
		})
	}
	req := ApplyRequest{}
	if err := save(&req); err != nil {
		t.Fatal(err)
	}
	if err := save(&ApplyRequest{}); err == nil {
		t.Fatal("accepted stale revision")
	}
	if len(req.Patches) != 1 || req.Patches[0].ActorID != "hero" {
		t.Fatal("lost reload signal")
	}
	payload, _ := json.Marshal(opPayload(req))
	if strings.Contains(string(payload), "private") {
		t.Fatal("private fields leaked")
	}
	var latest CharacterV3
	if err := f.db.First(&latest, "id=?", hero.ID).Error; err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(latest.TurnState)
	if latest.RuntimeRevision != 1 || !strings.Contains(string(data), "private-value") || !strings.Contains(string(data), "private-summon-data") {
		t.Fatal("private world was not merged")
	}
}
