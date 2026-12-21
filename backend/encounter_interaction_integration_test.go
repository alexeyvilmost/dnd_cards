package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestEncounterInteractionConsentAndAtomicCommit(t *testing.T) {
	f := openEncounterTransactionFixture(t)
	a, b := uuid.New(), uuid.New()
	target := uuid.New()
	exec := func(sql string, args ...any) {
		t.Helper()
		if err := f.db.Exec(sql, args...).Error; err != nil {
			t.Fatal(err)
		}
	}
	exec("ALTER TABLE characters_v3 ADD COLUMN resources jsonb, ADD COLUMN max_resources jsonb")
	exec("UPDATE characters_v3 SET user_id=?, resources='{\"action\":1}',max_resources='{\"action\":1}'", a)
	exec("INSERT INTO characters_v3(id,user_id,name,current_hp,max_hp,armor_class,current_encounter_id,turn_state,active_effects,resources,max_resources) VALUES(?,?,'Recipient',4,10,14,?,'{}','[]','{\"action\":1}','{\"action\":1}')", target, b, f.encounterID)
	members, _ := json.Marshal(Properties{a.String(), b.String(), f.ownerID.String()})
	state := fmt.Sprintf(`{"round":1,"activeIndex":0,"combatants":[{"actorId":"a","characterId":"%s","hp":10},{"actorId":"b","characterId":"%s","hp":4}]}`, f.characterID, target)
	exec("UPDATE encounters SET state=?::jsonb, member_user_ids=?::jsonb", state, string(members))
	ec := NewEncounterController(f.db, nil, nil)
	attempts := 0
	seen := map[uuid.UUID]string{}
	wrongID := false
	ec.interactionWorker = func(ctx context.Context, tx *gorm.DB, p encounterOffer, s, d CharacterV3, accept bool) (*roguelikeWorkerResult, error) {
		hash := "sha256:" + strings.Repeat("b", 64)
		result := &roguelikeWorkerResult{Status: "ready", ArtifactHash: hash, ContentManifestHash: hash, Public: JSONMap{"name": "Aid"}}
		if !accept {
			seen[p.ID] = p.Seed
			return result, nil
		}
		attempts++
		if seen[p.ID] == "" || seen[p.ID] != p.Seed {
			t.Error("seed changed on retry")
		}
		command := &CharacterRuntimeCommandRequest{CommandID: p.ID.String(), RulesetRef: CharacterRuntimeCommandRulesetRef{SystemID: DefaultCharacterSystemID, ContentHash: hash, ReleaseID: "active", ErrataVersion: "2024"}}
		for _, ch := range []CharacterV3{s, d} {
			hp, action := 10, 0
			if ch.ID == d.ID {
				hp = 7
				action = 1
			}
			command.Participants = append(command.Participants, CharacterRuntimeCommandParticipant{CharacterID: ch.ID.String(), ExpectedRuntimeRevision: ch.RuntimeRevision, Patch: CharacterRuntimeCommandPatch{
				CurrentHP: &hp, ActiveEffects: &ActiveEffectRows{}, TurnState: &JSONMap{"temp_hp": 0, "secret_turn": 4}, Resources: &JSONMap{"action": action}, MaxResources: &JSONMap{"action": 1},
			}})
			command.Events = append(command.Events, CharacterRuntimeCommandEvent{CharacterID: ch.ID.String(), Type: "narrative", Payload: JSONMap{"type": "narrative", "text": "private journal"}})
		}
		ps := command.Participants
		if ps[0].CharacterID > ps[1].CharacterID {
			ps[0], ps[1] = ps[1], ps[0]
		}
		if wrongID {
			ps[1].ExpectedRuntimeRevision++
		}
		result.PreparedCommand = command
		return result, nil
	}
	apply := func(player uuid.UUID, seq int, key uuid.UUID, body string, want int) string {
		t.Helper()
		recorder := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(recorder)
		raw := fmt.Sprintf(`{"expected_seq":%d,"command_id":"%s",%s}`, seq, key, body)
		c.Request = httptest.NewRequest("POST", "/commands", strings.NewReader(raw))
		c.Params = gin.Params{{Key: "id", Value: f.encounterID.String()}}
		c.Set("user_id", player)
		ec.ApplyOnce(c)
		text := recorder.Body.String()
		if recorder.Code != want {
			t.Fatalf("expected %d, got %d: %s", want, recorder.Code, text)
		}
		for _, secret := range []string{"privateActionOfferV1", "secret_turn", "private journal", "spell_option_id", "server-only-id"} {
			if strings.Contains(text, secret) {
				t.Fatalf("leaked %s", secret)
			}
		}
		return text
	}
	verify := func(revA, revB int64, hp, actions int, journal int64) {
		t.Helper()
		var ca, cb CharacterV3
		var rows int64
		if f.db.First(&ca, "id = ?", f.characterID).Error != nil || f.db.First(&cb, "id = ?", target).Error != nil || f.db.Model(&CharacterEvent{}).Count(&rows).Error != nil {
			t.Fatal("failed to read projections")
		}
		if ca.RuntimeRevision != revA || cb.RuntimeRevision != revB || cb.CurrentHP != hp || (*ca.Resources)["action"] != float64(actions) || rows != journal {
			t.Fatalf("unexpected projections: rev %d/%d hp %d action %v events %d", ca.RuntimeRevision, cb.RuntimeRevision, cb.CurrentHP, *ca.Resources, rows)
		}
	}
	offer := `"interaction":{"kind":"offer","offer":{"source":"a","target":"b","action_id":"server-only-id","relation":"ally","expected_runtime_revision":0}}`
	reply := func(id uuid.UUID, kind string) string {
		return fmt.Sprintf(`"interaction":{"kind":"%s","id":"%s"}`, kind, id)
	}
	id := uuid.New()
	apply(f.ownerID, 0, uuid.New(), offer, 403)
	apply(b, 0, uuid.New(), offer, 403)
	apply(a, 0, uuid.New(), offer+`,"patches":[{"actor_id":"a","set":{"hp":2}}]`, 400)
	apply(a, 0, uuid.New(), strings.Replace(offer, `"action_id"`, `"damage":42,"action_id"`, 1), 400)
	apply(a, 0, id, offer, 200)
	apply(a, 0, id, offer, 200)
	apply(a, 1, uuid.New(), reply(id, "accept"), 403)
	apply(f.ownerID, 1, uuid.New(), reply(id, "accept"), 403)
	apply(b, 1, uuid.New(), reply(id, "cancel"), 403)
	apply(b, 1, uuid.New(), reply(id, "decline"), 200)
	verify(0, 0, 4, 1, 0)
	id = uuid.New()
	apply(a, 2, id, offer, 200)
	apply(f.ownerID, 3, uuid.New(), `"patches":[{"actor_id":"b","set":{"hp":3}}]`, 200)
	apply(b, 3, uuid.New(), reply(id, "accept"), 409)
	apply(b, 4, uuid.New(), reply(id, "accept"), 409)
	verify(0, 1, 3, 1, 0)
	id = uuid.New()
	apply(a, 4, id, offer, 200)
	key := uuid.New()
	wrongID = true
	apply(b, 5, key, reply(id, "accept"), 409)
	verify(0, 1, 3, 1, 0)
	wrongID = false
	exec("ALTER TABLE character_events ADD CONSTRAINT force_failure CHECK(false)")
	apply(b, 5, key, reply(id, "accept"), 500)
	verify(0, 1, 3, 1, 0)
	exec("ALTER TABLE character_events DROP CONSTRAINT force_failure")
	apply(b, 5, key, reply(id, "accept"), 200)
	replay := apply(b, 5, key, reply(id, "accept"), 200)
	if !strings.Contains(replay, `"replayed":true`) || attempts != 3 {
		t.Fatal("replayed action was executed twice")
	}
	apply(b, 5, key, reply(id, "decline"), 409)
	apply(b, 6, uuid.New(), reply(id, "accept"), 409)
	verify(1, 2, 7, 0, 2)
	// Removals have a null value, but remain private SSE updates. A client
	// that saw the invitation must be able to remove it without a reload.
	for viewer, actorID := range map[uuid.UUID]string{a: "a", b: "b", uuid.New(): ""} {
		var event EncounterEvent
		if err := f.db.Where("encounter_id = ? AND seq = 6", f.encounterID).First(&event).Error; err != nil {
			t.Fatal(err)
		}
		projectEncounterEvent(event.Payload, viewer, false)
		cleared := ""
		for _, raw := range (*event.Payload)["patches"].([]interface{}) {
			patch := raw.(map[string]interface{})
			if value, ok := patch["set"].(map[string]interface{})["pendingInteraction"]; ok {
				if value != nil || cleared != "" {
					t.Fatal("unexpected interaction disclosure")
				}
				cleared = patch["actor_id"].(string)
			}
		}
		if cleared != actorID {
			t.Fatalf("clear: got %q want %q", cleared, actorID)
		}
	}
}
