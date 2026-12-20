package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

// Real HTTP, signed identities, isolated PostgreSQL schema, LISTEN and SSE.
// The three sessions share no auth state. No production transport is enabled.
func TestEncounterMultiplayerMasterAndTwoPlayers(t *testing.T) {
	f := openEncounterTransactionFixture(t)
	t.Setenv("JWT_SECRET", uuid.NewString())
	gm, a, b := f.ownerID, uuid.New(), uuid.New()
	charA, charB := uuid.New(), uuid.New()
	if err := f.db.Exec(`
		ALTER TABLE characters_v3 ADD COLUMN resources jsonb;
		CREATE TABLE users (id uuid primary key,username text,is_admin boolean default false,deleted_at timestamptz);
	`).Error; err != nil {
		t.Fatal(err)
	}
	auth := NewAuthService(f.db)
	tokens := map[uuid.UUID]string{}
	for _, id := range []uuid.UUID{gm, a, b} {
		if err := f.db.Exec("INSERT INTO users (id,username) VALUES (?,?)", id, id.String()).Error; err != nil {
			t.Fatal(err)
		}
		token, err := auth.generateJWTToken(User{ID: id, Username: id.String()})
		if err != nil {
			t.Fatal(err)
		}
		tokens[id] = "Bearer " + token
	}
	for id, player := range map[uuid.UUID]uuid.UUID{charA: a, charB: b} {
		if err := f.db.Exec(`INSERT INTO characters_v3(id,user_id,name,current_hp,max_hp,armor_class,resources,turn_state,active_effects) VALUES(?,?,'Player',8,10,12,'{"spell_slot_1":2,"untouched":3}','{"test":1}','[]')`, id, player).Error; err != nil {
			t.Fatal(err)
		}
	}
	hub := NewEncounterHub(os.Getenv("CANONICAL_RUNTIME_TEST_DSN"))
	ctx, cancel := context.WithCancel(context.Background())
	ready := hub.subscribe("test-listener")
	done := make(chan error, 1)
	go func() { done <- hub.listenLoopContext(ctx, f.db) }()
	defer func() { cancel(); <-done }()
	select {
	case <-ready:
	case <-time.After(5 * time.Second):
		t.Fatal("LISTEN did not start")
	}
	ec := NewEncounterController(f.db, hub, newEncounterInviteService([]byte(uuid.NewString()), encounterInviteTTL, time.Now))
	r := gin.New()
	r.Use(StrictAuthMiddleware(auth))
	r.GET("/:id", ec.Get)
	r.GET("/:id/stream", ec.Stream)
	r.GET("/:id/events", ec.Events)
	r.POST("/:id/invite", ec.IssueInvite)
	r.POST("/:id/join", ec.Join)
	r.POST("/:id/commands", ec.ApplyOnce)
	r.POST("/:id/apply", ec.Apply)
	server := httptest.NewServer(r)
	server.Client().Timeout = 15 * time.Second
	defer server.Close()
	defer server.CloseClientConnections()
	url := server.URL + "/" + f.encounterID.String()
	call := func(who uuid.UUID, path, body string) (int, string) {
		method := http.MethodPost
		if body == "" {
			method = http.MethodGet
		}
		req, err := http.NewRequest(method, url+path, strings.NewReader(body))
		if err != nil {
			return 0, err.Error()
		}
		req.Header.Set("Authorization", tokens[who])
		req.Header.Set("Content-Type", "application/json")
		res, err := server.Client().Do(req)
		if err != nil {
			return 0, err.Error()
		}
		defer res.Body.Close()
		data, err := io.ReadAll(res.Body)
		if err != nil {
			return 0, err.Error()
		}
		return res.StatusCode, string(data)
	}
	check := func(who uuid.UUID, path, body string, expected int) string {
		t.Helper()
		status, data := call(who, path, body)
		if status != expected {
			if path == "/invite" {
				data = "<redacted>"
			}
			t.Fatalf("%s expected %d got %d: %s", path, expected, status, data)
		}
		return data
	}
	command := func(seq int, fields string) string {
		return fmt.Sprintf(`{"command_id":"%s","expected_seq":%d,%s}`, uuid.New(), seq, fields)
	}
	invite := func() string {
		var v EncounterInviteResponse
		if err := json.Unmarshal([]byte(check(gm, "/invite", "{}", 200)), &v); err != nil || v.Token == "" {
			t.Fatal("missing invitation")
		}
		return fmt.Sprintf(`{"invite_token":%q}`, v.Token)
	}
	link := invite()
	check(a, "", "", 403)
	check(a, "/join", link, 200)
	check(b, "/join", link, 200)
	check(a, "/invite", "{}", 403)
	check(b, "/commands", `{"expected_seq":0}`, 400)
	check(gm, "/commands", command(0, `"round":1,"round":2`), 400)
	check(gm, "/commands", command(0, `"round":1,"activeIndex":2`), 400)
	check(gm, "/commands", command(0, `"events":[]`), 400)
	check(gm, "/commands", command(0, `"round":1`)+"{}", 400)
	check(a, "/apply", command(0, `"remove":["hero"]`), 400)
	add := func(actor string, id uuid.UUID) string {
		return fmt.Sprintf(`"add":[{"actorId":"%s","characterId":"%s"}]`, actor, id)
	}
	type result struct {
		player uuid.UUID
		status int
	}
	records := make(chan result, 2)
	gate := make(chan struct{})
	adds := map[uuid.UUID]string{a: add("a", charA), b: add("b", charB)}
	for who, fields := range adds {
		go func(who uuid.UUID, fields string) {
			<-gate
			status, _ := call(who, "/commands", command(0, fields))
			records <- result{who, status}
		}(who, fields)
	}
	close(gate)
	first, second := <-records, <-records
	if first.status == 409 {
		first, second = second, first
	}
	if first.status != 200 || second.status != 409 {
		t.Fatalf("concurrent statuses %d and %d", first.status, second.status)
	}
	check(second.player, "/commands", command(1, adds[second.player]), 200)
	// A second member has no journal rights over the first player's sheet.
	secret := fmt.Sprintf(`"log":[{"message":"public","targetCharacterId":"%s","type":"narrative","payload":{"type":"narrative","text":"private-roll-42"}}]`, charA)
	check(b, "/commands", command(2, secret), 403)
	check(b, "/commands", command(2, `"patches":[{"actor_id":"a","set":{"hp":0}}]`), 403)
	check(gm, "/commands", command(2, `"active_index":3`), 400)
	check(gm, "/commands", command(2, `"add":[{"actorId":"ghost","name":{},"hp":5,"maxHp":6,"ac":12}]`), 400)
	open := func(who uuid.UUID, since int) *bufio.Reader {
		t.Helper()
		ctx, stop := context.WithTimeout(context.Background(), 12*time.Second)
		t.Cleanup(stop)
		req, _ := http.NewRequestWithContext(ctx, "GET", fmt.Sprintf("%s/stream?since=%d", url, since), nil)
		req.Header.Set("Authorization", tokens[who])
		res, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { res.Body.Close() })
		reader := bufio.NewReader(res.Body)
		if line, err := reader.ReadString('\n'); err != nil || line != ": connected\n" {
			t.Fatalf("stream refused: %v %d", err, res.StatusCode)
		}
		reader.ReadString('\n')
		return reader
	}
	event := func(reader *bufio.Reader, seq int) string {
		t.Helper()
		if line, err := reader.ReadString('\n'); err != nil || line != fmt.Sprintf("id: %d\n", seq) {
			t.Fatalf("expected event %d got %q %v", seq, line, err)
		}
		data, _ := reader.ReadString('\n')
		reader.ReadString('\n')
		return data
	}
	master, playerA, playerB := open(gm, 2), open(a, 2), open(b, 2)
	incoming := `"patches":[{"actor_id":"a","set":{"hp":6}},{"actor_id":"a","set":{"temp":1,"pendingAttacks":[{"id":"private-hit","sourceName":"enemy","attackName":"hit","attackTotal":14,"damage":2},{"id":"next-hit","sourceName":"enemy","attackName":"hit","attackTotal":14,"damage":1}]}}],`
	check(gm, "/commands", command(2, strings.Replace(incoming, "next-hit", "private-hit", 1)+secret), 400)
	check(gm, "/commands", command(2, incoming+secret), 200)
	for _, reader := range []*bufio.Reader{master, playerA, playerB, open(b, 2)} {
		data := event(reader, 3)
		if !strings.Contains(data, "public") || strings.Contains(data, "private-roll") || strings.Contains(data, "pendingReaders") || strings.Contains(data, "private-hit") != (reader == master || reader == playerA) {
			t.Fatalf("wrong SSE projection: %s", data)
		}
	}
	for _, data := range []string{check(b, "", "", 200), check(b, "/events", "", 200), check(b, "/join", "{}", 200)} {
		if strings.Contains(data, "private-") || strings.Contains(data, "pendingReaders") {
			t.Fatal("leaked private metadata")
		}
	}
	if !strings.Contains(check(a, "", "", 200), "private-hit") {
		t.Fatal("missing own pending")
	}
	decision := `"decision":{"actor_id":"a","field":"pendingAttacks","pending_id":"private-hit","costs":{"spell_slot_1":{"before":2,"after":1},"reaction":{"before":1,"after":0}},"ledger":{"schemaVersion":1,"firedThisTurn":["reflected"],"firedThisRest":[]}},"patches":[{"actor_id":"a","set":{"hp":8,"temp":0}}],` + secret
	check(b, "/commands", command(3, decision), 403)
	check(a, "/commands", command(3, strings.Replace(decision, `"before":2`, `"before":3`, 1)), 409)
	check(a, "/commands", command(3, strings.Replace(decision, `"after":1`, `"after":3`, 1)), 400)
	if err := f.db.Exec("ALTER TABLE character_events ADD CONSTRAINT fail_journal CHECK (false) NOT VALID").Error; err != nil {
		t.Fatal(err)
	}
	resolution := command(3, decision)
	check(a, "/commands", resolution, 500)
	if err := f.db.Exec("ALTER TABLE character_events DROP CONSTRAINT fail_journal").Error; err != nil {
		t.Fatal(err)
	}
	snapshot := check(a, "/commands", resolution, 200)
	if strings.Contains(snapshot, "private-hit") || !strings.Contains(snapshot, "next-hit") {
		t.Fatal("decision must remove exactly one prompt")
	}
	check(a, "/commands", command(4, decision), 409)
	check(gm, "/commands", command(4, `"add":[{"actorId":"spirit","name":"Summon","hp":8,"maxHp":8,"ac":11,"controllerUserId":"`+b.String()+`","controlSource":"manual-v1"}],"active_index":3`), 200)
	replay := check(a, "/commands", resolution, 200)
	if !strings.Contains(replay, `"committed_seq":4`) || !strings.Contains(replay, `"seq":5`) || !strings.Contains(replay, `"replayed":true`) {
		t.Fatalf("wrong replay: %s", replay)
	}
	check(a, "/commands", strings.Replace(resolution, `"hp":8`, `"hp":7`, 1), 409)
	var count int64
	if err := f.db.Model(&CharacterEvent{}).Where("character_id=?", charA).Count(&count).Error; err != nil || count != 2 {
		t.Fatalf("journal count=%d err=%v", count, err)
	}
	var ch CharacterV3
	if err := f.db.First(&ch, "id=?", charA).Error; err != nil || ch.CurrentHP != 8 || (*ch.Resources)["spell_slot_1"] != float64(1) || (*ch.Resources)["reaction"] != float64(0) || (*ch.Resources)["untouched"] != float64(3) || (*ch.TurnState)["test"] != float64(1) || (*ch.TurnState)["rules_engine_runtime_v1"] == nil {
		t.Fatalf("wrong decision state %v", err)
	}
	control := func(id string, player uuid.UUID) string {
		return fmt.Sprintf(`"assign_creature":{"actor_id":"%s","controller_user_id":"%s"}`, id, player)
	}
	hp := `"patches":[{"actor_id":"spirit","set":{"hp":7}}]`
	check(b, "/commands", command(5, hp), 403)
	check(a, "/commands", command(5, control("spirit", a)), 403)
	check(gm, "/commands", command(5, control("b", a)), 400)
	check(gm, "/commands", command(5, control("spirit", uuid.New())), 400)
	check(gm, "/commands", command(5, control("spirit", a)), 200)
	check(a, "/commands", command(6, `"remove":["spirit"]`), 403)
	check(b, "/commands", command(6, hp), 403)
	check(a, "/commands", command(6, hp), 200)
	for seq := 4; seq <= 7; seq++ {
		event(playerA, seq)
	}
	revoke := command(7, fmt.Sprintf(`"revoke_user_id":"%s"`, a))
	check(b, "/commands", revoke, 403)
	revoked := check(gm, "/commands", revoke, 200)
	if !strings.Contains(revoked, `"activeIndex":2`) || strings.Contains(revoked, charA.String()) || strings.Contains(revoked, a.String()) {
		t.Fatalf("wrong revoke state: %s", revoked)
	}
	if _, err := playerA.ReadString('\n'); err != io.EOF {
		t.Fatalf("expected stream closure: %v", err)
	}
	for _, path := range []string{"", "/events", "/stream"} {
		check(a, path, "", 403)
	}
	check(a, "/commands", resolution, 403)
	check(a, "/join", link, 403)
	check(a, "/join", "{}", 403)
	if err := f.db.Model(&CharacterV3{}).Where("id=? AND current_encounter_id IS NULL", charA).Count(&count).Error; err != nil || count != 1 {
		t.Fatal("unlink failed")
	}
	event(open(b, 7), 8)
	check(a, "/join", invite(), 200)
	check(a, "/commands", command(8, hp), 403)

	// Campaign enrollment sends just identifiers. Do not duplicate actors,
	// re-enroll removed ones or trust the client's character snapshot on retry.
	x, y := uuid.New(), uuid.New()
	for _, id := range []uuid.UUID{x, y} {
		if err := f.db.Exec(`INSERT INTO characters_v3(id,user_id,name,current_hp,max_hp,armor_class,active_effects) VALUES(?,?,'Prepared',5,9,15,'[]')`, id, gm).Error; err != nil {
			t.Fatal(err)
		}
	}
	batch := command(8, fmt.Sprintf(`"add":[{"actorId":"first","characterId":"%s"},{"actorId":"second","characterId":"%s"}]`, x, y))
	check(b, "/commands", batch, 403)
	joined := check(gm, "/commands", batch, 200)
	if strings.Count(joined, `"name":"Prepared"`) != 2 || strings.Count(joined, `"ac":15`) != 2 {
		t.Fatal("did not enroll both authoritative snapshots")
	}
	again := check(gm, "/commands", batch, 200)
	if strings.Count(again, `"name":"Prepared"`) != 2 || !strings.Contains(again, `"replayed":true`) || !strings.Contains(again, `"seq":9`) {
		t.Fatal("duplicated group on retry")
	}
	check(gm, "/commands", command(9, `"remove":["first"]`), 200)
	again = check(gm, "/commands", batch, 200)
	if strings.Contains(again, x.String()) || !strings.Contains(again, `"committed_seq":9`) || !strings.Contains(again, `"seq":10`) {
		t.Fatal("retry restored a removed character")
	}

	t.Run("healing and costs share both revisions", func(t *testing.T) {
		read := func() CharacterV3 {
			t.Helper()
			var owner CharacterV3
			if err := f.db.First(&owner, "id = ?", charB).Error; err != nil {
				t.Fatal(err)
			}
			return owner
		}
		original := read()
		if original.CurrentHP != 8 || original.Resources == nil || (*original.Resources)["spell_slot_1"] != float64(2) {
			t.Fatal("unexpected healing fixture")
		}
		base := original.RuntimeRevision
		heal := func(seq int, revision int64, health, slots int) string {
			return command(seq, fmt.Sprintf(`"patches":[{"actor_id":"b","set":{"hp":%d,"temp":2,"activeEffects":[{"id":"renewed","name":"Renewed"}]}}],
				"sheet":{"character_id":"%s","patch":{"expected_runtime_revision":%d,"resources":{"spell_slot_1":%d,"untouched":3},"turn_state":{"test":1,"private_price":"secret-payment"}}}`, health, charB, revision, slots))
		}
		attempt := heal(10, base, 10, 1)
		check(gm, "/commands", attempt, 403)
		check(a, "/commands", attempt, 403)
		check(b, "/commands", strings.Replace(attempt, charB.String(), y.String(), 1), 403)
		check(b, "/commands", strings.Replace(attempt, `"spell_slot_1":1`, `"spell_slot_1":-2`, 1), 422)
		check(b, "/commands", strings.Replace(attempt, `"test":1`, `"temp_hp":1`, 1), 400)
		check(b, "/commands", strings.Replace(attempt, `"resources":`, `"current_hp":5,"resources":`, 1), 400)
		check(b, "/apply", "{"+strings.SplitN(attempt, ",", 2)[1], 400)
		if !strings.Contains(check(b, "/commands", heal(10, base+1, 10, 1), 409), "runtime_revision_conflict") {
			t.Fatal("missing sheet CAS")
		}
		if !strings.Contains(check(b, "/commands", heal(9, base, 10, 1), 409), "encounter_revision_conflict") {
			t.Fatal("missing board CAS")
		}
		// The receipt is inserted after both writes. A failure at that point
		// must leave the character, room and event log unchanged.
		if err := f.db.Exec("ALTER TABLE character_runtime_commands ADD CONSTRAINT fail_receipt CHECK (false) NOT VALID").Error; err != nil {
			t.Fatal(err)
		}
		check(b, "/commands", attempt, 500)
		if err := f.db.Exec("ALTER TABLE character_runtime_commands DROP CONSTRAINT fail_receipt").Error; err != nil {
			t.Fatal(err)
		}
		afterFailure := read()
		if afterFailure.CurrentHP != 8 || afterFailure.RuntimeRevision != base ||
			(*afterFailure.Resources)["spell_slot_1"] != float64(2) || (*afterFailure.TurnState)["private_price"] != nil ||
			!strings.Contains(check(b, "", "", 200), `"seq":10`) {
			t.Fatal("partial sheet or room write after receipt failure")
		}
		if err := f.db.Model(&EncounterEvent{}).Where("encounter_id = ? AND seq > ?", f.encounterID, 10).Count(&count).Error; err != nil || count != 0 {
			t.Fatal("failed sheet edit left an event")
		}

		damage := command(10, `"patches":[{"actor_id":"b","set":{"hp":5}}]`)
		start := make(chan struct{})
		for who, body := range map[uuid.UUID]string{gm: damage, b: attempt} {
			go func(who uuid.UUID, body string) {
				<-start
				code, _ := call(who, "/commands", body)
				records <- result{who, code}
			}(who, body)
		}
		close(start)
		winner, loser := <-records, <-records
		if winner.status == 409 {
			winner, loser = loser, winner
		}
		if winner.status != 200 || loser.status != 409 {
			t.Fatalf("racing damage/healing statuses %d %d", winner.status, loser.status)
		}
		afterRace := read()
		seq := 11
		if winner.player == gm {
			if afterRace.CurrentHP != 5 || (*afterRace.Resources)["spell_slot_1"] != float64(2) ||
				afterRace.RuntimeRevision != base+1 || (*afterRace.TurnState)["private_price"] != nil {
				t.Fatal("losing heal spent a slot")
			}
			attempt = heal(seq, base+1, 7, 1)
			check(b, "/commands", attempt, 200)
			seq++
		}
		afterHeal := read()
		if afterHeal.RuntimeRevision != base+int64(seq-10) || (*afterHeal.Resources)["spell_slot_1"] != float64(1) ||
			(*afterHeal.TurnState)["private_price"] != "secret-payment" || (*afterHeal.TurnState)["temp_hp"] != float64(2) ||
			afterHeal.ActiveEffects == nil || len(*afterHeal.ActiveEffects) != 1 {
			t.Fatal("heal was not atomic")
		}
		if !strings.Contains(check(b, "/commands", attempt, 200), `"access_mode":"owner"`) {
			t.Fatal("missing current owner snapshot on replay")
		}
		check(gm, "/commands", command(seq, `"patches":[{"actor_id":"b","set":{"hp":4}}]`), 200)
		receipt := check(b, "/commands", attempt, 200)
		if !strings.Contains(receipt, `"replayed":true`) || !strings.Contains(receipt, `"current_hp":4`) {
			t.Fatal("a replay replaced a later GM edit")
		}
		current := read()
		if current.RuntimeRevision != afterHeal.RuntimeRevision+1 || current.CurrentHP != 4 || (*current.Resources)["spell_slot_1"] != float64(1) {
			t.Fatal("duplicate expense or healing")
		}
		check(b, "/commands", strings.Replace(attempt, `"spell_slot_1":1`, `"spell_slot_1":0`, 1), 409)
		for _, data := range []string{check(a, "", "", 200), check(gm, "/events", "", 200), event(open(a, seq-1), seq)} {
			if strings.Contains(data, "secret-payment") || strings.Contains(data, "spell_slot_1") || strings.Contains(data, `"sheet"`) {
				t.Fatal("private sheet included in shared room data")
			}
		}
	})
}
