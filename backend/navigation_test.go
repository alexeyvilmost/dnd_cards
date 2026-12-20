package main

import (
	"encoding/json"
	"net/http"
	"testing"

	"dnd-cards-backend/itemsource"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func TestNavigationSearchAndRecentVisibility(t *testing.T) {
	t.Setenv("JWT_SECRET", characterV3AccessTestSecret)
	f := openCharacterV3AccessFixture(t)
	t.Setenv("CONTENT_ADMIN_USER_IDS", f.administrator.ID.String())
	if err := f.db.AutoMigrate(&Card{}, &EntityTagAssignment{}, &RoguelikeRun{}, &Handout{}); err != nil {
		t.Fatal(err)
	}
	// The live index is maintained by migration 281/284. Avoid seeding unrelated catalogs.
	if err := f.db.Exec("CREATE TABLE entity_reference_nodes(entity_type text,entity_id text,name text)").Error; err != nil {
		t.Fatal(err)
	}
	for i, source := range []string{itemsource.PlayersHandbook, "unpublished"} {
		id := uuid.New()
		row := Card{ID: id, Name: []string{"Звёздный свет", "Звёздная тень"}[i], CardNumber: id.String(), Rarity: RarityCommon, Source: &source}
		if err := f.db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
		if err := f.db.Exec("INSERT INTO entity_reference_nodes VALUES ('card',?,?)", id.String(), row.Name).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, row := range []Handout{
		{ID: uuid.New(), OwnerID: f.owner.ID, Name: "Звезда", Document: json.RawMessage("{}")},
		{ID: uuid.New(), OwnerID: f.other.ID, Name: "Звезда 10%", Public: true, Document: json.RawMessage("{}")},
	} {
		if err := f.db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
	}
	run := RoguelikeRun{ID: uuid.New(), UserID: f.owner.ID, SourceCharacterID: f.ownerCharacter.ID, CharacterID: f.deleteCharacter.ID, Status: RoguelikeStatusActive, Phase: RoguelikePhaseCombat, Revision: 1, RunSeed: "fixture", Encounter: JSONMap{}, Shop: JSONMap{}, Checkpoint: JSONMap{}, LastReward: JSONMap{}}
	if err := f.db.Model(&f.deleteCharacter).Update("character_type", "dungeon_crawl").Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Create(&run).Error; err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	registerNavigationRoutes(r.Group("/api"), f.auth, f.db)
	owner, admin := f.token(t, f.owner), f.token(t, f.administrator)
	check := func(token, term string, status int, names ...string) []navigationRow {
		t.Helper()
		method, path := http.MethodPost, "/api/navigation/search"
		if term == "" {
			method, path = http.MethodGet, "/api/navigation/recent"
		}
		response := performCharacterV3Request(t, r, method, path, token, map[string]any{"query": term})
		if response.Code != status || response.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatalf("status %d: %s", response.Code, response.Body)
		}
		if status != 200 {
			return nil
		}
		var body struct {
			Results []navigationRow `json:"results"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if len(body.Results) != len(names) {
			t.Fatalf("query %q expected %v, got %+v", term, names, body)
		}
		for _, name := range names {
			found := false
			for _, row := range body.Results {
				if row.Name == name {
					found = true
				}
			}
			if !found {
				t.Fatalf("missing %s: %+v", name, body)
			}
		}
		return body.Results
	}
	check("", "", 401)
	check("", "Я", 400)
	check("", "ЗВеЗД", 200, "Звёздный свет", "Звезда 10%")
	check(owner, "звёзд", 200, "Звёздный свет", "Звезда 10%", "Звезда")
	check(admin, "звезд", 200, "Звёздный свет", "Звёздная тень", "Звезда 10%")
	check("", "%_", 200)
	check("", "hero", 200)
	check(owner, "hero", 200, "Owner hero")
	rows := check(owner, "", 200, "Owner hero", "Owner delete")
	for _, row := range rows {
		if row.Name == "Owner delete" && (row.Kind != "battle" || row.ID != run.ID.String()) {
			t.Fatalf("wrong battle route %+v", row)
		}
	}
	if err := f.db.Model(&run).Update("status", RoguelikeStatusDefeat).Error; err != nil {
		t.Fatal(err)
	}
	check(owner, "", 200, "Owner hero")
}
