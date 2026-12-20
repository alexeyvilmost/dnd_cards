package main

import (
	"encoding/json"
	"testing"
)

func TestUrvinExpansionFreezesContentOnce(t *testing.T) {
	d := testUrvinRules(t)
	legacy, err := mapFromJSON(d)
	if err != nil {
		t.Fatal(err)
	}
	if err = injectUrvinExpansion(&d); err != nil {
		t.Fatal(err)
	}
	for _, aura := range d.Auras {
		if aura.Mechanics["equipment_synergy"] == nil {
			t.Fatalf("no equipment synergy for %s", aura.Key)
		}
	}
	frozen, err := mapFromJSON(d)
	if err != nil {
		t.Fatal(err)
	}
	before, err := urvinRules(&RoguelikeRun{ModeRules: legacy})
	if err != nil {
		t.Fatal(err)
	}
	after, err := urvinRules(&RoguelikeRun{ModeRules: frozen})
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for i, encounter := range after.Encounters {
		for j, row := range encounter.Monsters {
			if len(before.Encounters[i].Monsters[j].Phases) != 0 {
				t.Fatal("old snapshots must not gain phases")
			}
			if (encounter.Kind == "boss" && j == 0) != (len(row.Phases) > 0) {
				t.Fatalf("unexpected phases for %s / %s", encounter.Kind, row.Slug)
			}
			if len(row.Phases) > 0 {
				seen[row.Slug] = true
				original := JSONMap{"experience": 200}
				m := Monster{AI: &original}
				applyEncounterPhases(&m, row.Phases)
				if original["health_phases"] != nil || (*m.AI)["experience"] != 200 || (*m.AI)["health_phases"] == nil {
					t.Fatal("encounter must own its own snapshot")
				}
			}
		}
	}
	if len(seen) != 4 || before.Auras[0].Mechanics["equipment_synergy"] != nil {
		t.Fatal("wrong roster or changed legacy auras")
	}
}

func TestUrvinExpansionKeepsCustomRules(t *testing.T) {
	var custom UrvinDefinition
	if err := json.Unmarshal([]byte(`{"auras":[{"key":"phoenix","description":"Custom","mechanics":{"activation":{"mode":"active"},"effects":[]}}],"encounters":[{"kind":"boss","monsters":[{"slug":"urvin-stone-warden","health_phases":[{"id":"custom"}]}]}]}`), &custom); err != nil {
		t.Fatal(err)
	}
	if err := injectUrvinExpansion(&custom); err != nil {
		t.Fatal(err)
	}
	if custom.Auras[0].Description != "Custom" || custom.Encounters[0].Monsters[0].Phases[0]["id"] != "custom" {
		t.Fatal("overrode custom content")
	}
}
