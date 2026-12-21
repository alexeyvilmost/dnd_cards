package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// The declaration is private, not a combatant patch. The server pins both
// controllers, both revisions and the compiled catalog before asking consent.
// One active turn has at most one outstanding cross-sheet invitation.
type EncounterInteraction struct {
	Kind  string                `json:"kind"`
	ID    *uuid.UUID            `json:"id,omitempty"`
	Offer *EncounterActionOffer `json:"offer,omitempty"`
}

type EncounterActionOffer struct {
	Source        string              `json:"source"`
	Target        string              `json:"target"`
	Revision      *int64              `json:"expected_runtime_revision"`
	ActionID      string              `json:"action_id"`
	SpellOptionID string              `json:"spell_option_id,omitempty"`
	Relation      string              `json:"relation"`
	Choices       map[string][]string `json:"choices,omitempty"`
}

const encounterOfferKey = "privateActionOfferV1"

type encounterOffer struct {
	ID                                    uuid.UUID
	Offer                                 EncounterActionOffer
	SourceID, TargetID, Sender, Recipient uuid.UUID
	TargetRevision                        int64
	Manifest, Artifact, Seed, Name        string
	Round                                 int
}

type encounterInteractionWorker func(context.Context, *gorm.DB, encounterOffer, CharacterV3, CharacterV3, bool) (*roguelikeWorkerResult, error)

func prepareEncounterInteraction(ctx context.Context, tx *gorm.DB, pending encounterOffer, source, target CharacterV3, accept bool) (*roguelikeWorkerResult, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	client := inventoryClient()
	if client.URL == "" || len(client.Token) < 32 {
		return nil, &encounterAccessError{Status: http.StatusServiceUnavailable, Message: "Сервис правил временно недоступен."}
	}
	// The API has verified ownership and room membership. Neither sheet nor
	// the prepared patches are returned to either browser or to the GM.
	target.AccessMode = characterV3AccessOwner
	source.Notes, source.Description, target.Notes, target.Description = "", "", "", ""
	extra := map[string]any{
		"target": target, "commandId": pending.ID.String(), "actionId": pending.Offer.ActionID,
		"spellOptionId": pending.Offer.SpellOptionID, "choices": pending.Offer.Choices,
		"relation": pending.Offer.Relation, "round": pending.Round,
	}
	if accept {
		extra["seed"] = pending.Seed
	}
	result, _, err := prepareCharacterWorker(ctx, tx.WithContext(ctx), client, "/encounter-action", source.UserID, source, extra)
	if err != nil {
		var rejected *roguelikeWorkerRejection
		if errors.As(err, &rejected) {
			return nil, &encounterAccessError{Status: http.StatusUnprocessableEntity, Message: rejected.Message, Code: rejected.Code}
		}
		if ctx.Err() != nil {
			return nil, &encounterAccessError{Status: http.StatusServiceUnavailable, Message: "Сервис правил не успел ответить. Обновите бой."}
		}
		return nil, &encounterAccessError{Status: http.StatusUnprocessableEntity, Message: "Не удалось применить действие. Проверьте стоимость и цель. Для дополнительных реакций или перемещения нужен мастер."}
	}
	return result, nil
}

func validateEncounterInteraction(req ApplyRequest) error {
	i := req.Interaction
	if i == nil {
		return nil
	}
	bad := errors.New("для совместного действия требуется отдельная команда с корректным выбором")
	if req.CommandID == nil || req.Sheet != nil || req.Decision != nil || req.AssignCreature != nil || req.RevokeUserID != nil ||
		req.ActiveIndex != nil || req.Round != nil || len(req.Add)+len(req.Remove)+len(req.Patches)+len(req.Log)+len(req.Events) > 0 {
		return bad
	}
	if i.Kind == "accept" || i.Kind == "decline" || i.Kind == "cancel" {
		if i.ID == nil || *i.ID == uuid.Nil || i.Offer != nil {
			return bad
		}
		return nil
	}
	o := i.Offer
	if i.Kind != "offer" || o == nil || i.ID != nil || o.Source == o.Target || o.Revision == nil || *o.Revision < 0 ||
		!boundedString(o.Source, true, 255) || !boundedString(o.Target, true, 255) || !boundedString(o.ActionID, true, 1024) ||
		len(o.SpellOptionID) > 2048 || (o.Relation != "ally" && o.Relation != "enemy" && o.Relation != "neutral") || len(o.Choices) > 16 {
		return bad
	}
	for key, values := range o.Choices {
		if !boundedString(key, true, 255) || len(values) == 0 || len(values) > 16 || key == "__proto__" || key == "constructor" || key == "prototype" {
			return bad
		}
		for _, value := range values {
			if !boundedString(value, true, 512) {
				return bad
			}
		}
	}
	return nil
}

func readEncounterOffer(state JSONMap) (*encounterOffer, error) {
	if state[encounterOfferKey] == nil {
		return nil, nil
	}
	var offer encounterOffer
	data, err := json.Marshal(state[encounterOfferKey])
	if err != nil || json.Unmarshal(data, &offer) != nil || offer.ID == uuid.Nil || offer.Offer.Revision == nil || offer.Seed == "" {
		return nil, errors.New("invalid encounter offer")
	}
	return &offer, nil
}

func clearEncounterInteraction(state JSONMap, req *ApplyRequest, pending *encounterOffer) {
	delete(state, encounterOfferKey)
	for _, actorID := range []string{pending.Offer.Source, pending.Offer.Target} {
		removed := false
		for _, id := range req.Remove {
			if id == actorID {
				removed = true
			}
		}
		if !removed {
			req.Patches = append(req.Patches, CombatantPatch{ActorID: actorID, Set: JSONMap{"pendingInteraction": nil}})
		}
	}
}

// A normal GM override, turn change, removal or revocation invalidates the
// old declaration, even if an actor ID is subsequently reused. Independent
// changes can coexist, but the next response still needs a fresh room CAS.
func invalidateEncounterInteraction(state JSONMap, req *ApplyRequest) error {
	p, err := readEncounterOffer(state)
	if p == nil || err != nil {
		return err
	}
	touches := func(id string) bool { return id == p.Offer.Source || id == p.Offer.Target }
	expire := req.Round != nil || req.ActiveIndex != nil
	for _, id := range req.Remove {
		expire = expire || touches(id)
	}
	for _, patch := range req.Patches {
		expire = expire || touches(patch.ActorID)
	}
	if expire {
		clearEncounterInteraction(state, req, p)
	}
	return nil
}

func encounterInteractionStale() error {
	return &encounterAccessError{Status: http.StatusConflict, Code: "encounter_revision_conflict", Message: "Ход, лист или действие изменились. Обновите бой и предложите действие заново."}
}

func (ec *EncounterController) resolveInteraction(ctx context.Context, tx *gorm.DB, room *Encounter, caller uuid.UUID, state JSONMap, combatants []map[string]interface{}, actors map[string]encounterActorAccess, characters map[uuid.UUID]CharacterV3, req *ApplyRequest) error {
	i := req.Interaction
	if i == nil {
		return invalidateEncounterInteraction(state, req)
	}
	p, err := readEncounterOffer(state)
	if err != nil {
		return err
	}
	forbidden := &encounterAccessError{Status: http.StatusForbidden, Message: "Только владелец может предложить действие своего персонажа или ответить за цель."}
	active, _ := numberFromJSON(state["activeIndex"])
	round, _ := numberFromJSON(state["round"])
	round = max(1, round)
	if i.Kind == "offer" {
		if p != nil {
			return &encounterAccessError{Status: http.StatusConflict, Message: "На этом ходу уже ожидается ответ."}
		}
		o := *i.Offer
		a, b := actors[o.Source], actors[o.Target]
		if !a.IsCharacter || !b.IsCharacter || a.ControllerUserID != caller || a.ControllerUserID == b.ControllerUserID || a.CharacterID == b.CharacterID {
			return forbidden
		}
		p = &encounterOffer{ID: *req.CommandID, Offer: o, SourceID: a.CharacterID, TargetID: b.CharacterID, Sender: caller, Recipient: b.ControllerUserID, TargetRevision: characters[b.CharacterID].RuntimeRevision, Round: round}
		p.Seed, err = newRoguelikeSeed()
		if err != nil {
			return err
		}
	} else {
		if p == nil || p.ID != *i.ID {
			return encounterInteractionStale()
		}
		if (i.Kind == "cancel" && caller != p.Sender) || (i.Kind != "cancel" && caller != p.Recipient) {
			return forbidden
		}
	}
	source, target := characters[p.SourceID], characters[p.TargetID]
	if source.UserID != p.Sender || target.UserID != p.Recipient || actors[p.Offer.Source].CharacterID != p.SourceID ||
		actors[p.Offer.Target].CharacterID != p.TargetID || source.CurrentEncounterID == nil || *source.CurrentEncounterID != room.ID ||
		target.CurrentEncounterID == nil || *target.CurrentEncounterID != room.ID {
		return forbidden
	}
	if i.Kind == "cancel" || i.Kind == "decline" {
		clearEncounterInteraction(state, req, p)
		return nil
	}
	if active < 0 || active >= len(combatants) || combatants[active]["actorId"] != p.Offer.Source || round != p.Round ||
		source.RuntimeRevision != *p.Offer.Revision || target.RuntimeRevision != p.TargetRevision {
		return encounterInteractionStale()
	}
	for _, ch := range []CharacterV3{source, target} {
		if ch.CharacterType == "dungeon_crawl" || characterSaleCombatActive(ch.TurnState) {
			return forbidden
		}
	}
	for _, row := range combatants {
		if row["actorId"] != p.Offer.Source && row["actorId"] != p.Offer.Target {
			continue
		}
		for _, key := range []string{"pendingSaves", "pendingAttacks"} {
			if queue, _ := row[key].([]interface{}); len(queue) > 0 {
				return &encounterAccessError{Status: 409, Message: "Сначала завершите текущую реакцию или спасбросок."}
			}
		}
	}
	result, err := ec.interactionWorker(ctx, tx, *p, source, target, i.Kind == "accept")
	if err != nil {
		return err
	}
	name, _ := result.Public["name"].(string)
	if !boundedString(name, true, 512) || result.Status != "ready" || !runtimeCommandSHA256Pattern.MatchString(result.ContentManifestHash) || !runtimeCommandSHA256Pattern.MatchString(result.ArtifactHash) {
		return errors.New("incomplete encounter preview")
	}
	if i.Kind == "offer" {
		if result.PreparedCommand != nil {
			return errors.New("encounter preview returned a transition")
		}
		p.Name, p.Manifest, p.Artifact = name, result.ContentManifestHash, result.ArtifactHash
		state[encounterOfferKey] = p
		save, _ := result.Public["save"].(bool)
		for _, id := range []string{p.Offer.Source, p.Offer.Target} {
			prompt := JSONMap{"id": p.ID.String(), "actionName": name, "sourceName": source.Name, "targetName": target.Name, "outgoing": id == p.Offer.Source, "save": save, "relation": p.Offer.Relation}
			if kind, _ := result.Public["entityType"].(string); kind == "action" || kind == "spell" {
				raw, _ := result.Public["entityId"].(string)
				if id, err := uuid.Parse(raw); err == nil && id.String() == raw && id != uuid.Nil {
					prompt["entityType"], prompt["entityId"] = kind, raw
				}
			}
			req.Patches = append(req.Patches, CombatantPatch{ActorID: id, Set: JSONMap{"pendingInteraction": prompt}})
		}
		return nil
	}
	if p.Manifest != result.ContentManifestHash || p.Artifact != result.ArtifactHash || p.Name != name {
		return encounterInteractionStale()
	}
	if err = commitEncounterInteraction(tx, room.ID, p, characters, result, req); err != nil {
		return err
	}
	clearEncounterInteraction(state, req, p)
	return nil
}

func commitEncounterInteraction(tx *gorm.DB, room uuid.UUID, p *encounterOffer, characters map[uuid.UUID]CharacterV3, result *roguelikeWorkerResult, req *ApplyRequest) error {
	command := result.PreparedCommand
	if command == nil || command.CommandID != p.ID.String() || command.RoguelikeRunID != "" || command.RoguelikeIntent != "" || len(command.Participants) != 2 {
		return errors.New("unexpected encounter worker transition")
	}
	_, ids, err := validateCharacterRuntimeCommand(*command)
	if err != nil {
		return &encounterAccessError{Status: 422, Message: "Результат действия не прошёл проверку листов. Состояние не изменилось."}
	}
	for index, id := range ids {
		actorID := p.Offer.Source
		if id == p.TargetID {
			actorID = p.Offer.Target
		} else if id != p.SourceID {
			return errors.New("encounter participant mismatch")
		}
		person := characters[id]
		part := command.Participants[index]
		patch := part.Patch
		if patch.CurrentHP == nil || patch.ActiveEffects == nil || patch.TurnState == nil || patch.Resources == nil || patch.MaxResources == nil || part.ExpectedRuntimeRevision != person.RuntimeRevision || characterSaleCombatActive(patch.TurnState) {
			return encounterInteractionStale()
		}
		updates, err := runtimeCommandUpdates(person, patch)
		if err != nil {
			return &encounterAccessError{Status: 422, Message: "Изменение листа невозможно. Хиты и ресурсы сохранены."}
		}
		modified := tx.Model(&CharacterV3{}).Where("id = ? AND user_id = ? AND current_encounter_id = ? AND runtime_revision = ?", id, person.UserID, room, part.ExpectedRuntimeRevision).Updates(updates)
		if modified.Error != nil {
			return modified.Error
		}
		if modified.RowsAffected != 1 {
			return encounterInteractionStale()
		}
		var saved CharacterV3
		if err = tx.Where("id = ? AND user_id = ? AND current_encounter_id = ? AND runtime_revision = ?", id, person.UserID, room, part.ExpectedRuntimeRevision+1).First(&saved).Error; err != nil {
			return err
		}
		characters[id] = saved
		req.Patches = append(req.Patches, CombatantPatch{ActorID: actorID, Set: JSONMap{"hp": saved.CurrentHP, "temp": characterTempHP(saved), "activeEffects": jsonCompatible(saved.ActiveEffects)}})
	}
	outcome, _ := result.Public["outcome"].(string)
	message := fmt.Sprintf("%s → %s · %s", characters[p.SourceID].Name, characters[p.TargetID].Name, p.Name)
	if strings.TrimSpace(outcome) != "" && len(message)+len(outcome)+8 <= maxEncounterLogMessageBytes {
		message += " · " + outcome
	}
	req.Log = append(req.Log, BattleLogEntry{Message: message})
	for _, event := range command.Events {
		req.Log = append(req.Log, BattleLogEntry{Type: event.Type, Payload: event.Payload, TargetCharacterID: event.CharacterID})
	}
	return nil
}
