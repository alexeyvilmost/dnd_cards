package main

import (
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// Keep the full combat log in encounter_events for forensic replay. The
// public log is only its messages. A sheet reads its own EngineEvents via
// character_events. Pending prompts belong to the GM and their addressee.
func hideEncounterPrompts(row map[string]interface{}) {
	delete(row, "pendingSaves")
	delete(row, "pendingAttacks")
	delete(row, "pendingInteraction")
}

func hasEncounterPrompts(row map[string]interface{}) bool {
	// A null field is also a private patch. Keep its recipient pinned, or a
	// connected sheet will never dismiss the previous prompt after consent.
	_, saves := row["pendingSaves"]
	_, attacks := row["pendingAttacks"]
	_, interaction := row["pendingInteraction"]
	return saves || attacks || interaction
}

// For pre-existing rooms ownerUserId in JSON is a display hint, not proof.
// Resolve ownership from the character table, in one query even for List.
func projectEncounterStates(db *gorm.DB, viewer uuid.UUID, rooms []Encounter) error {
	private := map[uuid.UUID][]map[string]interface{}{}
	for _, enc := range rooms {
		if enc.State == nil {
			continue
		}
		delete(*enc.State, "inviteGeneration")
		delete(*enc.State, encounterOfferKey)
		if viewer == enc.OwnerUserID {
			continue
		}
		rows, err := combatantMaps(*enc.State)
		if err != nil {
			return err
		}
		for _, row := range rows {
			if !hasEncounterPrompts(row) {
				continue
			}
			raw, _ := row["characterId"].(string)
			id, err := uuid.Parse(raw)
			if err != nil || id == uuid.Nil {
				hideEncounterPrompts(row)
				continue
			}
			private[id] = append(private[id], row)
		}
	}
	if len(private) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, 0, len(private))
	for id := range private {
		ids = append(ids, id)
	}
	var owned []uuid.UUID
	if err := db.Model(&CharacterV3{}).Where("user_id = ? AND id IN ?", viewer, ids).Pluck("id", &owned).Error; err != nil {
		return err
	}
	for _, id := range owned {
		delete(private, id)
	}
	for _, rows := range private {
		for _, row := range rows {
			hideEncounterPrompts(row)
		}
	}
	return nil
}

// Pin readers when writing the event. An actor ID may be re-used after
// removal. Reconstructing the recipient from today's actor would leak an
// earlier player's prompts. Legacy events without a pin are GM-only for
// these fields. The current snapshot is authoritative for reconnects.
func pinEncounterReaders(payload JSONMap, req ApplyRequest, actors map[string]encounterActorAccess) {
	readers := map[string]interface{}{}
	for _, patch := range req.Patches {
		actor := actors[patch.ActorID]
		if hasEncounterPrompts(patch.Set) && actor.IsCharacter {
			readers[patch.ActorID] = actor.ControllerUserID.String()
		}
	}
	if len(readers) > 0 {
		payload["pendingReaders"] = readers
	}
}

// Consumes the freshly decoded event on each read, never the persisted row.
func projectEncounterEvent(payload *JSONMap, viewer uuid.UUID, gm bool) {
	if payload == nil {
		return
	}
	op := *payload
	readers, _ := op["pendingReaders"].(map[string]interface{})
	delete(op, "pendingReaders")
	if raw, ok := op["log"].([]interface{}); ok {
		messages := []interface{}{}
		for _, item := range raw {
			entry, _ := item.(map[string]interface{})
			if s, ok := entry["message"].(string); ok && s != "" {
				messages = append(messages, map[string]interface{}{"message": s})
			}
		}
		op["log"] = messages
	}
	if gm {
		return
	}
	for _, field := range []string{"patches", "add"} {
		rows, _ := op[field].([]interface{})
		for _, item := range rows {
			row, _ := item.(map[string]interface{})
			if field == "patches" {
				id, _ := row["actor_id"].(string)
				if readers[id] == viewer.String() {
					continue
				}
				row, _ = row["set"].(map[string]interface{})
			}
			hideEncounterPrompts(row)
		}
	}
}
