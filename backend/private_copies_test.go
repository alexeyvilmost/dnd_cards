package main

import (
	"dnd-cards-backend/migrations"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func privateCopiesFixture(t *testing.T) characterV3AccessFixture {
	t.Helper()
	t.Setenv("JWT_SECRET", characterV3AccessTestSecret)
	f := openCharacterV3AccessFixture(t)
	db, err := f.db.DB()
	if err != nil {
		t.Fatal(err)
	}
	for _, migration := range migrations.GetAllMigrations() {
		if migration.Version == "311_private_copies" {
			if err = migration.Up(db); err != nil {
				t.Fatal(err)
			}
			registerPrivateCopyRoutes(f.router, f.auth, f.db)
			return f
		}
	}
	t.Fatal("missing private copies migration")
	return f
}

func privateCopyRequest(f characterV3AccessFixture, method, path, token, owner, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "/api/private-copies/"+path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if owner != "" {
		req.Header.Set("X-Copy-Owner", owner)
	}
	out := httptest.NewRecorder()
	f.router.ServeHTTP(out, req)
	return out
}

const privateLibraryExample = `{"revision":0,"document":{"favorites":[{"kind":"spells","id":"my-spell"}],"collections":[{"id":"c","name":"Список","entries":[]}],"filters":[{"id":"f","name":"Свет","kind":"spells","query":"type=spells&spellLevel=1"}]}}`
const privateSheetExample = `{"revision":0,"document":{"favorites":["class:one"],"layout":{"gear":["features","inventory"]}}}`
const privateSetsExample = `{"revision":0,"document":{"sets":[{"id":"key","name":"Комплект","items":[{"id":"map","copies":50}]}]}}`

func privateLabExample(id, owner string) string {
	scene := fmt.Sprintf(`{"version":1,"characters":{"%[1]s":{"id":"%[1]s","user_id":"%[2]s","access_mode":"owner"}},"turnState":{"solo_combat_v1":{"schemaVersion":1,"characterId":"%[1]s","world":{"scene":{"mode":"encounter","initiative":["%[1]s","dragon"]},"actors":{"%[1]s":{},"dragon":{}}},"catalogActions":[{"id":"spark","name":"Искра"}],"tokens":{"%[1]s":{"actorId":"%[1]s"}},"initiative":[{"actorId":"%[1]s"},{"actorId":"dragon"}]}}}`, id, owner)
	return fmt.Sprintf(`{"revision":0,"document":{"version":1,"scene":%[1]s,"snapshots":{"start":%[1]s,"previous":%[1]s,"action":{"scene":%[1]s,"command":{"intent":{"type":"action","actionId":"spark","actorId":"%[2]s","targetIds":["dragon"]}}}}}}`, scene, id)
}

func TestPrivateCopiesOwnerRevisionAndTombstone(t *testing.T) {
	f := privateCopiesFixture(t)
	owner, other := f.owner.ID.String(), f.other.ID.String()
	token, otherToken, admin := f.token(t, f.owner), f.token(t, f.other), f.token(t, f.administrator)
	call := func(method, path, bearer, account, body string, want int) string {
		t.Helper()
		out := privateCopyRequest(f, method, path, bearer, account, body)
		if out.Code != want || !strings.Contains(out.Header().Get("Cache-Control"), "no-store") {
			t.Fatalf("%s %s: %d want %d %s", method, path, out.Code, want, out.Body.String())
		}
		return out.Body.String()
	}
	key := "library/self"
	call("GET", key, "", owner, "", 401)
	call("GET", key, token, "", "", 403)
	call("PUT", key, otherToken, owner, privateLibraryExample, 403)
	call("DELETE", key+"?revision=0", token, other, "", 403)
	call("GET", "arbitrary/self", token, owner, "", 400)
	call("GET", "library/"+owner, token, owner, "", 400)
	call("GET", "sheet/self", token, owner, "", 400)
	if got := call("GET", key, token, owner, "", 200); got != `{"revision":0}` {
		t.Fatal(got)
	}
	for path, body := range map[string]string{
		key: privateLibraryExample, "handouts/self": privateSetsExample,
		"sheet/" + f.ownerCharacter.ID.String(): privateSheetExample,
		"lab/" + f.ownerCharacter.ID.String():   privateLabExample(f.ownerCharacter.ID.String(), owner),
	} {
		first := call("PUT", path, token, owner, body, 200)
		if !strings.Contains(first, `"revision":1`) || !strings.Contains(first, `"updatedAt"`) || strings.Contains(first, "document") {
			t.Fatal(first)
		}
		saved := call("GET", path, token, owner, "", 200)
		var before, after map[string]any
		if json.Unmarshal([]byte(body), &before) != nil || json.Unmarshal([]byte(saved), &after) != nil {
			t.Fatal(saved)
		}
		a, _ := json.Marshal(before["document"])
		b, _ := json.Marshal(after["document"])
		if string(a) != string(b) || after["revision"] != float64(1) || after["updatedAt"] == nil {
			t.Fatal(saved)
		}
		call("PUT", path, token, owner, body, 409)
		call("DELETE", path+"?revision=0", token, owner, "", 409)
	}
	if got := call("GET", key, otherToken, other, "", 200); got != `{"revision":0}` {
		t.Fatal(got)
	}
	for _, kind := range []string{"sheet/", "lab/"} {
		path := kind + f.ownerCharacter.ID.String()
		call("GET", path, otherToken, other, "", 404)
		call("GET", path, admin, f.administrator.ID.String(), "", 404)
		call("DELETE", path+"?revision=1", otherToken, other, "", 404)
		call("GET", kind+f.publicCharacter.ID.String(), token, owner, "", 404)
	}
	call("PUT", "sheet/"+f.otherCharacter.ID.String(), token, owner, privateSheetExample, 404)
	call("PUT", "lab/"+f.otherCharacter.ID.String(), token, owner, privateLabExample(f.otherCharacter.ID.String(), owner), 404)
	call("PUT", "lab/"+f.ownerCharacter.ID.String(), token, owner, privateLabExample(f.ownerCharacter.ID.String(), other), 400)
	// A stale previous scene may still include a sheet that is no longer
	// owned. Even a forged matching user_id cannot authorize that snapshot.
	snapshot := func(ally string) string {
		var payload copyMap
		if err := json.Unmarshal([]byte(privateLabExample(f.ownerCharacter.ID.String(), owner)), &payload); err != nil {
			t.Fatal(err)
		}
		payload["revision"] = 1
		previous := copyObject(copyObject(copyObject(payload["document"])["snapshots"])["previous"])
		copyObject(previous["characters"])[ally] = copyMap{"id": ally, "user_id": owner, "access_mode": "owner"}
		state := copyObject(copyObject(previous["turnState"])["solo_combat_v1"])
		state["controlledCharacterIds"] = []string{f.ownerCharacter.ID.String(), ally}
		copyObject(copyObject(state["world"])["actors"])[ally] = copyMap{}
		copyObject(state["tokens"])[ally] = copyMap{"actorId": ally}
		raw, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}
	call("PUT", "lab/"+f.ownerCharacter.ID.String(), token, owner, snapshot(f.otherCharacter.ID.String()), 404)
	call("PUT", "lab/"+f.ownerCharacter.ID.String(), token, owner, snapshot(f.deleteCharacter.ID.String()), 200)
	call("DELETE", key, token, owner, "", 400)
	if got := call("DELETE", key+"?revision=1", token, owner, "", 200); got != `{"revision":2}` {
		t.Fatal(got)
	}
	if got := call("GET", key, token, owner, "", 200); got != `{"revision":2}` {
		t.Fatal(got)
	}
	call("PUT", key, token, owner, privateLibraryExample, 409)
	call("PUT", key, token, owner, strings.Replace(privateLibraryExample, "revision\":0", "revision\":2", 1), 200)
	if err := f.db.Delete(&f.ownerCharacter).Error; err != nil {
		t.Fatal(err)
	}
	call("GET", "sheet/"+f.ownerCharacter.ID.String(), token, owner, "", 404)
	if err := f.db.Unscoped().Delete(&f.ownerCharacter).Error; err != nil {
		t.Fatal(err)
	}
	var left int64
	if err := f.db.Table("private_copies").Where("scope=?", f.ownerCharacter.ID.String()).Count(&left).Error; err != nil || left != 0 {
		t.Fatal(err, left)
	}
}

func TestPrivateCopiesConcurrentCASAndQuota(t *testing.T) {
	f := privateCopiesFixture(t)
	token, owner := f.token(t, f.owner), f.owner.ID.String()
	codes := make(chan int, 2)
	for range 2 {
		go func() {
			codes <- privateCopyRequest(f, "PUT", "library/self", token, owner, privateLibraryExample).Code
		}()
	}
	if a, b := <-codes, <-codes; !(a == 200 && b == 409 || b == 200 && a == 409) {
		t.Fatalf("expected one successful concurrent write and one conflict, got %d,%d", a, b)
	}
	// Generate the large quota fixture in the isolated database, never on disk.
	if err := f.db.Exec(`INSERT INTO private_copies(owner_id,kind,scope,revision,document) VALUES(?, 'lab', ?, 1,jsonb_build_object('padding',repeat('x',?)))`, f.owner.ID, f.deleteCharacter.ID.String(), privateAccountLimit).Error; err != nil {
		t.Fatal(err)
	}
	send := func(path, payload string, want int) {
		t.Helper()
		out := privateCopyRequest(f, "PUT", path, token, owner, payload)
		if out.Code != want {
			t.Fatal(out.Code, out.Body.String())
		}
	}
	send("handouts/self", privateSetsExample, 413)
	// Two different documents fit individually but exceed the total together.
	// The owner lock must serialize their quota checks even on initial insert.
	if err := f.db.Exec(`UPDATE private_copies SET document=jsonb_build_object('padding',repeat('x',?)) WHERE kind='lab'`, privateAccountLimit-4096).Error; err != nil {
		t.Fatal(err)
	}
	var sets []any
	for index := range 24 {
		sets = append(sets, copyMap{"name": fmt.Sprintf("Set %02d", index), "id": fmt.Sprint(index), "items": []copyMap{{"id": strings.Repeat("x", 36), "copies": 50}}})
	}
	raw, err := json.Marshal(copyMap{"revision": 0, "document": copyMap{"sets": sets}})
	if err != nil {
		t.Fatal(err)
	}
	handouts := string(raw)
	sheet := strings.Replace(privateSheetExample, `"class:one"`, `"class:`+strings.Repeat("a", 850)+`","class:`+strings.Repeat("b", 850)+`","class:`+strings.Repeat("c", 850)+`"`, 1)
	go func() { codes <- privateCopyRequest(f, "PUT", "handouts/self", token, owner, handouts).Code }()
	go func() {
		codes <- privateCopyRequest(f, "PUT", "sheet/"+f.ownerCharacter.ID.String(), token, owner, sheet).Code
	}()
	if a, b := <-codes, <-codes; !(a == 200 && b == 413 || a == 413 && b == 200) {
		t.Fatalf("concurrent quota: %d,%d", a, b)
	}
	if err := f.db.Delete(&f.deleteCharacter).Error; err != nil {
		t.Fatal(err)
	}
	send("library/self", strings.Replace(privateLibraryExample, `"revision":0`, `"revision":1`, 1), 200)
	send("library/self", strings.Repeat("x", privateCopyLimit+1025), 413)
	send("lab/"+f.ownerCharacter.ID.String(), strings.Repeat("x", privateLabLimit+1025), 413)
	scene := privateLabExample(f.ownerCharacter.ID.String(), owner)
	send("lab/"+f.ownerCharacter.ID.String(), strings.Replace(scene, `"dragon":{}`, `"dragon":{"name":"`+strings.Repeat("x", 2<<20)+`"}`, 1), 200)
}

func TestPrivateCopiesRejectUnrelatedAndAmbiguousData(t *testing.T) {
	id, owner := "dc13cb11-4dcc-45b0-a6ef-c17cae478124", "f2dcda04-1be7-4e51-95be-ab069bb29185"
	scene := privateLabExample(id, owner)
	for _, row := range []struct{ kind, body string }{
		{"library", privateLibraryExample + "{}"},
		{"library", strings.Replace(privateLibraryExample, `"revision":0`, `"revision":0,"revision":0`, 1)},
		{"library", strings.Replace(privateLibraryExample, "spellLevel=1", "token=secret", 1)},
		{"library", strings.Replace(privateLibraryExample, "\"spells\"", "\"users\"", 1)},
		{"handouts", strings.Replace(privateSetsExample, "\"copies\":50", "\"copies\":51", 1)},
		{"sheet", strings.Replace(privateSheetExample, "features", "other", 1)},
		{"sheet", strings.Replace(privateSheetExample, "class:", "hidden:", 1)},
		{"handouts", privateLibraryExample},
		{"lab", strings.Replace(scene, "\"world\":{", "\"world\":{\"__proto__\":{},", 1)},
		{"lab", strings.Replace(scene, "solo_combat_v1", "solo_combat_v2", 1)},
		{"lab", strings.Replace(scene, "\"scene\":{", "\"scene\":{\"history\":{},", 1)},
		{"lab", strings.Replace(scene, `"dragon":{}`, `"dragon":{"access_token":"sensitive"}`, 1)},
		{"lab", strings.Replace(scene, `"dragon":{}`, `"dragon":`+strings.Repeat("[", 100)+strings.Repeat("]", 100), 1)},
		{"lab", strings.Replace(scene, `"actorId":"`+id+`"`, `"actorId":"dragon"`, 1)},
	} {
		key := privateCopyKey{Scope: id, Kind: row.kind}
		key.Owner = uuid.MustParse(owner)
		if _, ok := key.validateCopy([]byte(row.body), map[string]bool{}); ok {
			t.Fatalf("accepted malformed %s", row.kind)
		}
	}
}
