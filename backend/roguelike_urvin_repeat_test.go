package main

import (
	"bytes"
	"dnd-cards-backend/itemsource"
	"encoding/json"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/google/uuid"
)

func TestUrvinStartPrivateProjections(t *testing.T) {
	source := testCharacterV3(uuid.New(), "private-build-only")
	classID := uuid.New()
	source.ClassID = &classID
	source.RuleState = &JSONMap{"itemFeatRuleInput": JSONMap{"draft": JSONMap{"notes": "sensitive"}}}
	source.Notes, source.Description, source.AvatarURL = "sensitive", "sensitive", "sensitive"
	source.TurnState = &JSONMap{"nested": "sensitive"}
	source.ActiveEffects = &ActiveEffectRows{{Name: "sensitive"}}
	source.Resources = &JSONMap{"secret": "sensitive"}
	source.MaxResources = &JSONMap{"points": 2}
	run := RoguelikeRun{Mode: urvinMode, ModeRules: JSONMap{}, UserID: source.UserID, CharacterID: uuid.New(), Status: RoguelikeStatusVictory, Phase: RoguelikePhaseEnded}
	run.Character = &CharacterV3{ID: run.CharacterID, UserID: source.UserID, CharacterType: "dungeon_crawl"}
	if canRepeatUrvinStart(&run) {
		t.Fatal("old journey advertised an absent build")
	}
	if err := saveUrvinStart(&run, []CharacterV3{source}); err != nil {
		t.Fatal(err)
	}
	input, err := json.Marshal(run.ModeRules)
	if err != nil || bytes.Contains(input, []byte("sensitive")) || bytes.Contains(input, []byte(source.ID.String())) || bytes.Contains(input, []byte(source.UserID.String())) || !bytes.Contains(input, []byte("points")) {
		t.Fatal("unexpected saved fields", err)
	}
	if !canRepeatUrvinStart(&run) {
		t.Fatal("missing private build")
	}
	run.Journey = JSONMap{"challenge_code": "U1-TEST"}
	if canRepeatUrvinStart(&run) {
		t.Fatal("challenge advertises private build")
	}
	run.Journey = JSONMap{}
	checkpoint, err := roguelikeCheckpoint(&run, run.Character)
	if err != nil {
		t.Fatal(err)
	}
	response, err := roguelikeRunResponse(&run)
	if err != nil {
		t.Fatal(err)
	}
	for label, value := range map[string]any{"json": run, "compact": compactCombatFrame(&run), "checkpoint": checkpoint, "receipt": response} {
		raw, err := json.Marshal(value)
		if err != nil || bytes.Contains(raw, []byte(urvinStartKey)) || bytes.Contains(raw, []byte(source.Name)) {
			t.Fatal("private start leaked", label, err)
		}
	}
}

func TestUrvinRepeatOwnedStart(t *testing.T) {
	t.Setenv("JWT_SECRET", characterV3AccessTestSecret)
	f := openCharacterV3AccessFixture(t)
	db := f.db
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(db.AutoMigrate(&RoguelikeRun{}, &RoguelikeCommandReceipt{}, &CharacterTemplate{}, &Effect{}, &Variable{}, &Action{}, &Class{}))
	must(db.Exec("CREATE TABLE roguelike_mode_definitions(id text PRIMARY KEY,definition jsonb)").Error)
	def := testUrvinRules(t)
	var auraID string
	for _, aura := range def.Auras {
		if aura.Key == "wealth" {
			auraID = aura.ID
		}
		must(db.Create(&Effect{ID: uuid.MustParse(aura.ID), Name: aura.Name, CardNumber: aura.CardNumber, Mechanics: &aura.Mechanics}).Error)
	}
	rules, err := mapFromJSON(def)
	must(err)
	must(db.Exec("INSERT INTO roguelike_mode_definitions VALUES(?,?)", urvinMode, rules).Error)
	classID := uuid.New()
	must(db.Create(&Class{ID: classID, Name: "Fixture"}).Error)
	source := itemsource.PlayersHandbook
	potion := Card{ID: uuid.New(), Source: &source, CardNumber: roguelikeHealingPotionCard, Name: "Potion", Rarity: RarityCommon}
	seedTaggedShopTest(t, db, potion)
	item := ownedTestCard(t, db, true)
	hero := testCharacterV3(f.owner.ID, "First")
	hero.ClassID = &classID
	hero.ClassLevels = &JSONMap{classID.String(): 1}
	hero.Abilities = &JSONMap{"str": 15}
	hero.Notes = "fixture notes"
	hero.AvatarURL = "data:fixture"
	hero.InventoryItems = &InventoryItemRows{{CardID: item.ID.String(), Qty: 2}, {CardID: potion.ID.String(), Qty: 1}}
	hero.Currency = &JSONMap{"gold": 2, "silver": 5, "platinum": 1}
	must(db.Omit("Group", "User").Create(&hero).Error)
	snapshot, err := templateSnapshot(hero)
	must(err)
	template := CharacterTemplate{ID: uuid.New(), Name: "Preset", Character: snapshot, Version: 1}
	must(db.Create(&template).Error)
	routes := f.router.Group("/api/roguelike/runs", StrictAuthMiddleware(f.auth))
	rc := NewRoguelikeController(db)
	routes.POST("", rc.Create)
	owner, other := f.token(t, f.owner), f.token(t, f.other)
	post := func(token string, body any) *httptest.ResponseRecorder {
		return performCharacterV3Request(t, f.router, "POST", "/api/roguelike/runs", token, body)
	}
	check := func(r *httptest.ResponseRecorder, status int) uuid.UUID {
		t.Helper()
		if r.Code != status {
			t.Fatalf("HTTP %d expected %d", r.Code, status)
		}
		if status != 201 {
			return uuid.Nil
		}
		var data struct {
			RunID uuid.UUID    `json:"run_id"`
			Run   RoguelikeRun `json:"run"`
		}
		must(json.Unmarshal(r.Body.Bytes(), &data))
		if data.RunID != uuid.Nil {
			return data.RunID
		}
		if data.Run.ID == uuid.Nil {
			t.Fatal("missing run id")
		}
		return data.Run.ID
	}
	initialID := check(post(owner, CreateRoguelikeRunRequest{Mode: urvinMode, AuraID: auraID, Difficulty: "hard", SourceCharacterID: hero.ID, Templates: []RoguelikeTemplateSource{{TemplateID: template.ID, Name: "Second"}}}), 201)
	get := func(id uuid.UUID) *RoguelikeRun {
		t.Helper()
		run, err := ownedRoguelikeRun(db, id, f.owner.ID, false)
		must(err)
		return run
	}
	first := get(initialID)
	repeat := CreateRoguelikeRunRequest{RepeatRunID: &initialID, CommandID: uuid.New()}
	check(post(other, repeat), 404)
	check(post(owner, repeat), 409)
	for _, bad := range []JSONMap{
		{"templates": []RoguelikeTemplateSource{{TemplateID: template.ID}}}, {"source_character_id": hero.ID},
		{"challenge_code": "U1-TEST"}, {"aura_id": auraID}, {"difficulty": "easy"}, {"challenge": true},
	} {
		bad["repeat_run_id"] = initialID
		bad["command_id"] = uuid.New()
		check(post(owner, bad), 400)
	}
	must(db.Model(&RoguelikeRun{}).Where("id=?", initialID).Updates(map[string]any{"status": "victory", "phase": "ended", "experience": 14000, "gold": 500, "attempt": 5, "checkpoint": JSONMap{"later": true}}).Error)
	must(db.Model(&CharacterV3{}).Where("id=?", first.CharacterID).Updates(map[string]any{"current_hp": 1, "level": 6, "name": "Renamed", "inventory_items": InventoryItemRows{}}).Error)
	must(db.Delete(&hero).Error)
	must(db.Delete(&template).Error)
	counts := func() [3]int64 {
		var result [3]int64
		for i, model := range []any{&RoguelikeRun{}, &CharacterV3{}, &RoguelikeCommandReceipt{}} {
			must(db.Unscoped().Model(model).Count(&result[i]).Error)
		}
		return result
	}
	oldHash := func() string {
		var result string
		must(db.Raw("SELECT md5(to_jsonb(r)::text || to_jsonb(c)::text) FROM roguelike_runs r JOIN characters_v3 c ON c.id=r.character_id WHERE r.id=?", initialID).Scan(&result).Error)
		return result
	}
	before, prior := counts(), oldHash()
	must(db.Model(&Card{}).Where("id=?", item.ID).Update("source", "Hidden source").Error)
	check(post(owner, repeat), 409)
	must(db.Model(&Card{}).Where("id=?", item.ID).Update("source", itemsource.PlayersHandbook).Error)
	// Failure after the sheets are inserted must roll back the entire start.
	must(db.Exec("UPDATE roguelike_mode_definitions SET definition=jsonb_set(definition,'{auras}',jsonb_build_array(definition->'auras'->0)) WHERE id='urvin'").Error)
	check(post(owner, repeat), 400)
	must(db.Exec("UPDATE roguelike_mode_definitions SET definition=? WHERE id='urvin'", rules).Error)
	if counts() != before || oldHash() != prior {
		t.Fatal("failed repeat changed state")
	}
	var responses [2]*httptest.ResponseRecorder
	var wg sync.WaitGroup
	for i := range responses {
		wg.Add(1)
		go func() { defer wg.Done(); responses[i] = post(owner, repeat) }()
	}
	wg.Wait()
	id := check(responses[0], 201)
	if id == initialID || check(responses[1], 201) != id || check(post(owner, repeat), 201) != id {
		t.Fatal("concurrent/retried start created another run")
	}
	if counts() != [3]int64{before[0] + 1, before[1] + 2, before[2]} || oldHash() != prior {
		t.Fatal("repeat changed old run/receipt, or wrong number of sheets")
	}
	started := get(id)
	if started.RunSeed == first.RunSeed || started.Status != "active" || started.Attempt != 1 || started.Experience != 0 || started.Gold != first.Gold || len(started.Characters) != 2 || started.Journey["difficulty"] != "hard" {
		t.Fatal("incorrect fresh state")
	}
	for i, member := range started.Characters {
		prev := first.Characters[i]
		if member.Name != prev.Name || member.Level != 1 || member.CurrentHP != prev.MaxHP || member.ID == prev.ID || member.SourceTemplateID != nil || member.UserID != f.owner.ID ||
			member.Notes != "" || member.AvatarURL != "" || member.CharacterType != "dungeon_crawl" || currencyCopper(member) != currencyCopper(prev) ||
			member.InventoryItems == nil || len(*member.InventoryItems) != 2 || (*member.InventoryItems)[1].Qty != 2 || member.ActiveEffects == nil || len(*member.ActiveEffects) != 1 ||
			(*member.ActiveEffects)[0].ID != auraID || (*member.ActiveEffects)[0].OwnerID != member.ID.String() || roguelikePartyMembers(started)[i].SourceCharacterID != member.ID {
			t.Fatalf("incorrect member %d", i)
		}
	}
	must(db.Delete(started).Error)
	check(post(owner, repeat), 404)
	repeat.CommandID = uuid.New()
	must(db.Model(&CharacterV3{}).Where("id=?", first.Characters[1].ID).Update("user_id", f.other.ID).Error)
	check(post(owner, repeat), 404)
	must(db.Delete(first).Error)
	check(post(owner, repeat), 404)
}
