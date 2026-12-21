package main

import (
	"dnd-cards-backend/migrations"
	"dnd-cards-backend/passivepresentation"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
)

func TestCatalogVersionsAccessComparisonRestoreAndConflicts(t *testing.T) {
	t.Setenv("JWT_SECRET", characterV3AccessTestSecret)
	f := openCharacterV3AccessFixture(t)
	t.Setenv("CONTENT_ADMIN_USER_IDS", f.administrator.ID.String())
	if err := f.db.AutoMigrate(&Spell{}, &Effect{}, &passivepresentation.Presentation{}); err != nil {
		t.Fatal(err)
	}
	spell := Spell{ID: uuid.New(), Name: "Пламя", Author: f.owner.ID.String(), Description: "Краткое описание", CardNumber: "S1", Rarity: RarityCommon, ImageURL: "sensitive", Mechanics: &JSONMap{"value": 1}}
	if err := f.db.Create(&spell).Error; err != nil {
		t.Fatal(err)
	}
	sqlDB, err := f.db.DB()
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range migrations.GetAllMigrations() {
		switch m.Version {
		case "281_entity_references", "284_entity_reference_coverage", "309_catalog_versions":
			if err := m.Up(sqlDB); err != nil {
				t.Fatal(err)
			}
		}
	}
	api := f.router.Group("/api")
	registerCatalogVersionRoutes(api, f.auth, f.db)
	api.PUT("/spells/:id", ContentEntityMutation(f.auth, f.db, "spells", false), NewSpellController(f.db).UpdateSpell)
	owner, other, admin := f.token(t, f.owner), f.token(t, f.other), f.token(t, f.administrator)
	base := "/api/catalog-versions/spell/" + spell.ID.String()
	request := func(method, path, token string, body any, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := performCharacterV3Request(t, f.router, method, path, token, body)
		if r.Code != want {
			t.Fatalf("%s %s: %d want %d %s", method, path, r.Code, want, r.Body.String())
		}
		return r
	}
	history := func(path, token string, count int) (string, []catalogVersion) {
		t.Helper()
		r := request("GET", path, token, nil, 200)
		if !strings.Contains(r.Header().Get("Cache-Control"), "no-store") || strings.Contains(r.Body.String(), "snapshot") {
			t.Fatal("unprotected or excessive list")
		}
		var d struct {
			Head     string
			Versions []catalogVersion
		}
		if err := json.Unmarshal(r.Body.Bytes(), &d); err != nil || len(d.Versions) != count {
			t.Fatal(err, r.Body.String())
		}
		return d.Head, d.Versions
	}
	request("GET", base, "", nil, 401)
	request("GET", base, other, nil, 403)
	request("GET", "/api/catalog-versions/users/"+spell.ID.String(), admin, nil, 400)
	history(base, owner, 0)
	history(base, admin, 0)
	request("GET", base+"/1", owner, nil, 404)
	request("PUT", "/api/spells/"+spell.ID.String(), owner, map[string]any{"name": "Искра", "duration": "1 минута", "mechanics": map[string]any{"value": 2}}, 200)
	head, rows := history(base, owner, 2)
	if rows[0].Editor != "self" || rows[0].Kind != "edit" || rows[1].Kind != "baseline" {
		t.Fatal(rows)
	}
	_, adminRows := history(base, admin, 2)
	if adminRows[0].Editor != "other" {
		t.Fatal(adminRows)
	}
	detail := fmt.Sprintf("%s/%s", base, rows[1].VersionID)
	raw := request("GET", detail, owner, nil, 200).Body.String()
	if strings.Contains(raw, "sensitive") || strings.Contains(raw, "author") || strings.Contains(raw, "support") || !strings.Contains(raw, "Пламя") {
		t.Fatal(raw)
	}
	request("GET", detail, other, nil, 403)
	restore := detail + "/restore"
	expected := map[string]any{"expected_head": head}
	request("POST", restore, other, expected, 403)
	request("POST", restore, owner, map[string]any{"expected_head": head, "snapshot": map[string]any{"author": other}}, 400)
	request("POST", restore, owner, map[string]any{"expected_head": "12345"}, 400)
	request("POST", restore, owner, map[string]any{"expected_head": uuid.NewString()}, 409)
	if err := f.db.Exec("UPDATE spells SET image_url='new-image',card_number='S2',support='{\"status\":\"verified\"}'").Error; err != nil {
		t.Fatal(err)
	}
	request("POST", restore, admin, expected, 200)
	if res := request("POST", restore, admin, expected, 200); !strings.Contains(res.Body.String(), `"replayed":true`) {
		t.Fatal(res.Body.String())
	}
	var restored Spell
	if err := f.db.First(&restored, "id=?", spell.ID).Error; err != nil || restored.Name != "Пламя" || restored.Duration != nil || restored.CardNumber != "S2" || restored.ImageURL != "new-image" || restored.Author != spell.Author || restored.Mechanics == nil || (*restored.Mechanics)["value"] != float64(1) {
		t.Fatalf("restore content: %+v %v", restored, err)
	}
	next, historyRows := history(base, owner, 3)
	if historyRows[0].Kind != "restore" || historyRows[0].RestoredRevision != 1 || historyRows[0].Revision != 3 {
		t.Fatal(historyRows)
	}
	// Race two different targets from the same head, with one guaranteed winner.
	if err := f.db.Exec("UPDATE spells SET name='Изменено'").Error; err != nil {
		t.Fatal(err)
	}
	request("POST", restore, owner, map[string]string{"expected_head": next}, 409)
	before, _ := history(base, owner, 4)
	var wg sync.WaitGroup
	statuses := make(chan int, 2)
	for _, row := range rows {
		wg.Add(1)
		go func() {
			defer wg.Done()
			statuses <- performCharacterV3Request(t, f.router, "POST", fmt.Sprintf("%s/%s/restore", base, row.VersionID), owner, map[string]string{"expected_head": before}).Code
		}()
	}
	wg.Wait()
	close(statuses)
	got := map[int]int{}
	for code := range statuses {
		got[code]++
	}
	if got[200] != 1 || got[409] != 1 {
		t.Fatalf("race %v", got)
	}
	history(base, owner, 5)
	passive := passivepresentation.Presentation{Key: "passive.guard", Name: "Стойка", Description: "Первая", Version: 1}
	if err := f.db.Create(&passive).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Exec("UPDATE passive_presentations SET description='Вторая',version=2").Error; err != nil {
		t.Fatal(err)
	}
	root := "/api/catalog-versions/passive/" + passive.Key
	request("GET", root, owner, nil, 403)
	current, entries := history(root, admin, 2)
	request("POST", fmt.Sprintf("%s/%s/restore", root, rows[1].VersionID), admin, map[string]string{"expected_head": current}, 404)
	request("POST", fmt.Sprintf("%s/%s/restore", root, entries[1].VersionID), admin, map[string]string{"expected_head": current}, 200)
	if err := f.db.First(&passive, "key=?", passive.Key).Error; err != nil || passive.Description != "Первая" || passive.Version != 3 {
		t.Fatal(err, passive)
	}
	if err := f.db.Exec("UPDATE spells SET author=?", f.other.ID.String()).Error; err != nil {
		t.Fatal(err)
	}
	request("GET", base, owner, nil, 403)
	history(base, other, 1)
	request("GET", detail, other, nil, 404)
	request("POST", restore, other, expected, 404)
	if err := f.db.Delete(&spell).Error; err != nil {
		t.Fatal(err)
	}
	request("GET", base, admin, nil, 404)
	request("POST", restore, admin, expected, 404)
}

func TestCatalogVersionsAllEditorsReferencesAndReview(t *testing.T) {
	t.Setenv("JWT_SECRET", characterV3AccessTestSecret)
	f := openCharacterV3AccessFixture(t)
	t.Setenv("CONTENT_ADMIN_USER_IDS", f.administrator.ID.String())
	exec := func(query string, args ...any) {
		t.Helper()
		if err := f.db.Exec(query, args...).Error; err != nil {
			t.Fatal(err)
		}
	}
	for kind, table := range contentReviewTables {
		if kind == "passive" {
			exec("CREATE TABLE passive_presentations(key text PRIMARY KEY, name text, version integer NOT NULL DEFAULT 1)")
		} else {
			exec("CREATE TABLE " + table + "(id uuid PRIMARY KEY, name text, author text, updated_at timestamptz, deleted_at timestamptz)")
		}
	}
	exec("ALTER TABLE monsters ADD COLUMN slug text DEFAULT 'test-monster'")
	exec("ALTER TABLE spells ADD COLUMN mechanics jsonb")
	exec("ALTER TABLE cards ADD COLUMN price numeric, ADD COLUMN description text")
	exec("ALTER TABLE actions ADD COLUMN resource text")
	exec("ALTER TABLE feats ADD COLUMN related_effects jsonb")
	pg, err := f.db.DB()
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range migrations.GetAllMigrations() {
		switch m.Version {
		case "274_manual_content_review", "277_partial_narrative_review", "281_entity_references", "284_entity_reference_coverage", "307_catalog_presentation", "309_catalog_versions":
			if err = m.Up(pg); err != nil {
				t.Fatal(err)
			}
		}
	}
	registerCatalogVersionRoutes(f.router.Group("/api"), f.auth, f.db)
	token := f.token(t, f.administrator)
	ids := map[string]string{}
	for kind, table := range contentReviewTables {
		id := uuid.NewString()
		ids[kind] = id
		if kind == "passive" {
			exec("INSERT INTO passive_presentations(key,name) VALUES(?,'Before')", id)
		} else {
			exec("INSERT INTO "+table+"(id,name,author) VALUES(?,'Before',?)", id, f.owner.ID.String())
		}
	}
	restore := func(kind string, source int, want int) {
		t.Helper()
		base := "/api/catalog-versions/" + kind + "/" + ids[kind]
		var d struct {
			Head     string
			Versions []catalogVersion
		}
		listed := performCharacterV3Request(t, f.router, "GET", base, token, nil)
		if err := json.Unmarshal(listed.Body.Bytes(), &d); err != nil || len(d.Versions) <= source {
			t.Fatalf("%s list %s", kind, listed.Body.String())
		}
		target := fmt.Sprintf("%s/%s/restore", base, d.Versions[source].VersionID)
		r := performCharacterV3Request(t, f.router, "POST", target, token, map[string]string{"expected_head": d.Head})
		if r.Code != want {
			t.Fatalf("%s restore %d: %s", kind, r.Code, r.Body.String())
		}
	}
	for kind, table := range contentReviewTables {
		exec("UPDATE " + table + " SET name='After'")
		restore(kind, 1, 200)
		var name string
		if err = f.db.Raw("SELECT name FROM " + table).Scan(&name).Error; err != nil || name != "Before" {
			t.Fatal(kind, name, err)
		}
	}
	exec("UPDATE cards SET price=12345678901234567.89")
	exec("UPDATE cards SET price=42,description='After'")
	restore("card", 1, 200)
	var ok bool
	if err = f.db.Raw("SELECT price=12345678901234567.89 AND description IS NULL FROM cards").Scan(&ok).Error; err != nil || !ok {
		t.Fatal("numeric precision or null lost", err)
	}
	exec("UPDATE spells SET mechanics='{\"damage\":1}'")
	exec("UPDATE spells SET support='{\"status\":\"verified\"}'")
	restore("spell", 1, 200)
	if err = f.db.Raw("SELECT support->>'status'='not_verified' AND mechanics IS NULL FROM spells").Scan(&ok).Error; err != nil || !ok {
		t.Fatal("review stale", err)
	}
	exec("UPDATE feats SET related_effects=jsonb_build_array(?::text)", ids["effect"])
	exec("UPDATE feats SET related_effects='[]'")
	exec("UPDATE effects SET deleted_at=now()")
	restore("feat", 1, 422)
	exec("UPDATE effects SET deleted_at=NULL")
	restore("feat", 1, 200)
	if err = f.db.Raw("SELECT EXISTS(SELECT 1 FROM entity_reference_resolved_edges WHERE source_type='feat' AND target_type='effect' AND target_id=? AND NOT missing)", ids["effect"]).Scan(&ok).Error; err != nil || !ok {
		t.Fatal("recovered dependency missing", err)
	}
	for n := 0; n < 27; n++ {
		exec("UPDATE actions SET name=?", fmt.Sprintf("Action %d", n))
	}
	base := "/api/catalog-versions/action/" + ids["action"]
	for index, path := range []string{base, base + "?before=6"} {
		var d struct {
			More     bool `json:"has_more"`
			Versions []catalogVersion
		}
		listed := performCharacterV3Request(t, f.router, "GET", path, token, nil)
		if err = json.Unmarshal(listed.Body.Bytes(), &d); err != nil || d.More != (index == 0) || len(d.Versions) != []int{25, 5}[index] || d.Versions[0].Revision != []int64{30, 5}[index] {
			t.Fatalf("invalid history page %d: %v", index, err)
		}
	}
}
