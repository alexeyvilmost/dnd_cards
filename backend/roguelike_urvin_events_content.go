package main

import (
	_ "embed"
	"encoding/json"
)

// Inline grants belong to the immutable event, not to an editable library
// entity. Do not invent a library UUID or accept mechanics from the browser.
type UrvinEventEffect struct {
	CardNumber  string  `json:"card_number"`
	Name        string  `json:"name"`
	Description string  `json:"description"`
	ImageURL    string  `json:"image_url,omitempty"`
	Type        string  `json:"effect_type"`
	Mechanics   JSONMap `json:"mechanics"`
}

// Keep display metadata on the granted effect, so it remains inspectable on
// the sheet after leaving the room, even without a permanent library identity.
func (effect UrvinEventEffect) withPreview(source string) UrvinEventEffect {
	metadata := JSONMap{"description": effect.Description, "image_url": effect.ImageURL, "effect_type": effect.Type, "source": source}
	mechanics := JSONMap{}
	for key, value := range effect.Mechanics {
		mechanics[key] = value
	}
	mechanics["runtime_preview"] = metadata
	effect.Mechanics = mechanics
	return effect
}

//go:embed roguelikecontent/urvin_events.json
var urvinEvents []byte

func injectUrvinEvents(def *UrvinDefinition) error {
	var events []UrvinEvent
	if err := json.Unmarshal(urvinEvents, &events); err != nil {
		return err
	}
	known := map[string]bool{}
	for _, existing := range def.Events {
		known[existing.ID] = true
	}
	for _, event := range events {
		if !known[event.ID] {
			def.Events = append(def.Events, event)
		}
	}
	return nil
}
