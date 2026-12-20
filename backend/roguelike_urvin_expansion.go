package main

import (
	_ "embed"
	"encoding/json"
)

// Only compose this pack while drawing a NEW definition. The original seed
// and all previously frozen ModeRules, encounters and combat artifacts stand.
//
//go:embed roguelikecontent/urvin_expansion.json
var urvinExpansion []byte

func injectUrvinExpansion(def *UrvinDefinition) error {
	var pack struct {
		Encounters []struct {
			Kind, Slug string
			Phases     []JSONMap
		}
		Synergies []struct {
			Aura, Description string
			Modifier          JSONMap
		}
	}
	if err := json.Unmarshal(urvinExpansion, &pack); err != nil {
		return err
	}
	for _, encounter := range def.Encounters {
		for i, entry := range encounter.Monsters {
			for _, rule := range pack.Encounters {
				if rule.Kind == encounter.Kind && rule.Slug == entry.Slug && entry.Phases == nil {
					encounter.Monsters[i].Phases = rule.Phases
				}
			}
		}
	}
	for i := range def.Auras {
		aura := &def.Auras[i]
		activation, _ := aura.Mechanics["activation"].(map[string]any)
		effects, ok := aura.Mechanics["effects"].([]any)
		if !ok || activation["mode"] != "passive" {
			continue
		}
		for _, option := range pack.Synergies {
			if option.Aura != aura.Key || aura.Mechanics["equipment_synergy"] != nil {
				continue
			}
			aura.Mechanics["equipment_synergy"] = option.Description
			aura.Description += " " + option.Description
			option.Modifier["requires_context"] = true
			aura.Mechanics["effects"] = append(effects, JSONMap{
				"resolution": "auto", "result": []JSONMap{option.Modifier},
			})
		}
	}
	return injectUrvinEvents(def)
}

func applyEncounterPhases(m *Monster, phases []JSONMap) {
	if len(phases) == 0 {
		return
	}
	ai := JSONMap{}
	if m.AI != nil {
		for k, v := range *m.AI {
			ai[k] = v
		}
	}
	if _, custom := ai["health_phases"]; !custom {
		ai["health_phases"] = phases
	}
	m.AI = &ai
}
