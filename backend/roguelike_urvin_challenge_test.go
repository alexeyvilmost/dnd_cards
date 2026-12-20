package main

import (
	"reflect"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestUrvinChallengePublicRecipe(t *testing.T) {
	def := testUrvinRules(t)
	presets := []CharacterTemplate{{ID: uuid.New(), Name: "Путник", Version: 1}, {ID: uuid.New(), Name: "Защитник", Version: 2}}
	request := CreateRoguelikeRunRequest{Challenge: true, Difficulty: "hard", AuraID: def.Auras[0].ID, Templates: []RoguelikeTemplateSource{
		{TemplateID: presets[1].ID, Name: "Private name"}, {TemplateID: presets[0].ID},
	}}
	fresh, err := urvinChallengeRecipe(request, def, presets, []byte("catalog"))
	if err != nil {
		t.Fatal(err)
	}
	if fresh.Templates[0].Name != presets[1].Name || fresh.Templates[1].Name != presets[0].Name || fresh.Difficulty != "hard" {
		t.Fatal(fresh)
	}
	replay := CreateRoguelikeRunRequest{ChallengeCode: fresh.Code}
	again, err := urvinChallengeRecipe(replay, def, presets, []byte("catalog"))
	if err != nil || !reflect.DeepEqual(fresh, again) {
		t.Fatal(again, err)
	}
	if !reflect.DeepEqual(generateUrvinRoute(urvinRouteSeed(fresh.Code), def), generateUrvinRoute(urvinRouteSeed(again.Code), def)) {
		t.Fatal("different route")
	}
	for _, code := range []string{"U1-ABC", "U1-!" + fresh.Code[4:], fresh.Code[:8] + "A" + fresh.Code[9:] + "A"} {
		if _, err := urvinChallengeRecipe(CreateRoguelikeRunRequest{ChallengeCode: code}, def, presets, []byte("catalog")); err == nil {
			t.Fatal("accepted invalid code", code)
		}
	}
	if _, err := urvinChallengeRecipe(replay, def, presets, []byte("changed")); err == nil {
		t.Fatal("accepted changed catalog")
	}
	presets[0].Version++
	if _, err := urvinChallengeRecipe(replay, def, presets, []byte("catalog")); err == nil {
		t.Fatal("accepted changed preset")
	}
	request.AuraID = def.Auras[4].ID
	if _, err := urvinChallengeRecipe(request, def, presets, nil); err == nil {
		t.Fatal("accepted solo aura for party")
	}
	request.AuraID = def.Auras[0].ID
	request.Templates[1] = request.Templates[0]
	if _, err := urvinChallengeRecipe(request, def, presets, nil); err == nil {
		t.Fatal("accepted duplicate")
	}
}

func TestUrvinRejectsInvalidStartingConditions(t *testing.T) {
	for _, req := range []CreateRoguelikeRunRequest{
		{Mode: "classic", Difficulty: "hard"},
		{Mode: urvinMode, Difficulty: "unknown"},
		{Mode: urvinMode, Challenge: true, SourceCharacterID: uuid.New()},
		{Mode: urvinMode, ChallengeCode: "U1-AAAA", SourceCharacterIDs: []uuid.UUID{uuid.New()}},
		{Mode: urvinMode, ChallengeCode: "U1-AAAA", AuraID: "other"},
		{Mode: urvinMode, ChallengeCode: "U1-AAAA", Difficulty: "hard"},
		{Mode: urvinMode, ChallengeCode: "U1-AAAA", Templates: []RoguelikeTemplateSource{{TemplateID: uuid.New()}}},
		{Mode: urvinMode, ChallengeCode: strings.Repeat("X", 1000)},
		{Mode: urvinMode, ChallengeCode: "U1-AAAA"},
		{Mode: urvinMode, Challenge: true},
	} {
		if err := prepareUrvinRequest(nil, &req); err == nil {
			t.Fatal(req)
		}
	}
	for _, mode := range []string{"", "standard", "easy", "hard"} {
		if err := prepareUrvinRequest(nil, &CreateRoguelikeRunRequest{Mode: urvinMode, Difficulty: mode}); err != nil {
			t.Fatal(err)
		}
	}
	if urvinMonsterHP(1, "easy") != 1 || urvinMonsterHP(12, "easy") != 10 || urvinMonsterHP(35, "hard") != 42 || urvinMonsterHP(22, "") != 22 {
		t.Fatal("incorrect HP")
	}
}

func TestUrvinEventExpansionPreservesCustomAndFrozenContent(t *testing.T) {
	def := testUrvinRules(t)
	custom := UrvinEvent{ID: "watchfire", Name: "Старое событие"}
	def.Events = append(def.Events, custom)
	run := RoguelikeRun{}
	var err error
	run.ModeRules, err = mapFromJSON(def)
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err = injectUrvinEvents(&def); err != nil {
			t.Fatal(err)
		}
	}
	frozen, err := urvinRules(&run)
	if err != nil || len(frozen.Events) != 6 || len(def.Events) != 7 || !reflect.DeepEqual(def.Events[5], custom) {
		t.Fatalf("expansion modified existing event: %v", err)
	}
	event := def.Events[6]
	if event.Options[0].Success.Effect == nil || event.Options[0].Failure.Effect == nil {
		t.Fatal("missing event outcomes")
	}
}

func TestUrvinTemporaryEffectsPreserveLocalPresentation(t *testing.T) {
	var def UrvinDefinition
	if err := injectUrvinEvents(&def); err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, event := range def.Events {
		for _, option := range event.Options {
			for _, outcome := range []UrvinOutcome{option.Success, option.Failure} {
				if effect := outcome.Effect; effect != nil {
					if !strings.HasPrefix(effect.ImageURL, "/assets/urvin/events/") || strings.Contains(effect.ImageURL, "..") || seen[effect.ImageURL] {
						t.Fatalf("invalid or duplicate local icon %q", effect.ImageURL)
					}
					seen[effect.ImageURL] = true
					grant := effect.withPreview(event.Name)
					preview, ok := combatWireMap(grant.Mechanics["runtime_preview"])
					if !ok || preview["source"] != event.Name || preview["description"] != effect.Description || effect.Mechanics["runtime_preview"] != nil {
						t.Fatal("inline effect preview lost or modified frozen source")
					}
				}
			}
		}
	}
	if len(seen) != 4 {
		t.Fatalf("unexpected temporary effect count: %d", len(seen))
	}
}
