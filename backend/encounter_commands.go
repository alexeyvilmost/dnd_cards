package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// A keyed command is a durable contract. Refuse ambiguous bodies and typos
// before hashing, so a client cannot receive a receipt for a dropped edit.
func decodeEncounterCommand(raw []byte, req *ApplyRequest) error {
	if _, err := decodeUniqueJSON(raw); err != nil {
		return err
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(req); err != nil {
		return err
	}
	if req.RevokeUserID == nil && req.AssignCreature == nil && req.Decision == nil && req.Interaction == nil &&
		len(req.Patches)+len(req.Remove)+len(req.Add)+len(req.Log)+len(req.Events) == 0 &&
		req.Round == nil && req.ActiveIndex == nil {
		return errors.New("empty command")
	}
	removed := make(map[string]bool, len(req.Remove))
	for _, id := range req.Remove {
		if removed[id] {
			return errors.New("duplicate removal")
		}
		removed[id] = true
	}
	for _, patch := range req.Patches {
		if removed[patch.ActorID] || len(patch.Set) == 0 {
			return errors.New("unapplied patch")
		}
	}
	return nil
}

func inviteGeneration(enc *Encounter) string {
	if enc.State == nil {
		return ""
	}
	version, _ := (*enc.State)["inviteGeneration"].(string)
	return version
}

// Called only after locking the room and rechecking access, including for
// retries. A receipt records neither the sheet nor private pending decisions.
func encounterReceipt(tx *gorm.DB, caller, room uuid.UUID, req ApplyRequest) (string, int64, error) {
	key := caller.String() + ":" + req.CommandID.String()
	if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", key).Error; err != nil {
		return "", 0, err
	}
	b, err := json.Marshal(req)
	if err != nil {
		return "", 0, err
	}
	hash := canonicalSHA256(append([]byte("encounter-apply:v1:"+room.String()+":"), b...))
	var receipt CharacterRuntimeCommandRecord
	err = tx.Where("user_id = ? AND command_id = ?", caller, *req.CommandID).First(&receipt).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return hash, 0, nil
	}
	if err != nil {
		return "", 0, err
	}
	if receipt.RequestHash != hash || receipt.RulesetRef["operation"] != "encounter-apply" || receipt.Response["encounter_id"] != room.String() {
		return "", 0, &encounterAccessError{Status: http.StatusConflict, Code: "encounter_command_conflict", Message: "Этот запрос уже использован для другой команды."}
	}
	seq, ok := receipt.Response["seq"].(float64)
	if !ok || seq < 1 {
		return "", 0, errors.New("invalid encounter command receipt")
	}
	return hash, int64(seq), nil
}

// Expand only after checking the original apply policy. These patches can
// never be submitted by a browser, even by the owner.
func expandEncounterControl(enc *Encounter, caller uuid.UUID, state JSONMap, actors map[string]encounterActorAccess, req *ApplyRequest) error {
	if req.RevokeUserID == nil && req.AssignCreature == nil {
		return nil
	}
	if caller != enc.OwnerUserID {
		return &encounterAccessError{Status: http.StatusForbidden, Message: "Участниками управляет только мастер."}
	}
	if (req.RevokeUserID != nil && req.AssignCreature != nil) || len(req.Patches)+len(req.Remove)+len(req.Add)+len(req.Log)+len(req.Events) > 0 || req.Round != nil || req.ActiveIndex != nil {
		return &encounterAccessError{Status: http.StatusBadRequest, Message: "Управление участниками требует отдельной команды."}
	}
	assign := func(id string, target *uuid.UUID) {
		set := JSONMap{"controllerUserId": nil, "controlSource": nil}
		if target != nil && *target != enc.OwnerUserID {
			set["controllerUserId"] = target.String()
			set["controlSource"] = "manual-v1"
		}
		req.Patches = append(req.Patches, CombatantPatch{ActorID: id, Set: set})
	}
	if transfer := req.AssignCreature; transfer != nil {
		actor, ok := actors[transfer.ActorID]
		if !ok || actor.IsCharacter || (transfer.ControllerUserID != nil && !isEncounterParticipant(enc, *transfer.ControllerUserID)) {
			return &encounterAccessError{Status: http.StatusBadRequest, Message: "Передавать можно только существо, и только участнику боя."}
		}
		assign(transfer.ActorID, transfer.ControllerUserID)
		return nil
	}
	target := *req.RevokeUserID
	if target == enc.OwnerUserID || !isEncounterParticipant(enc, target) {
		return &encounterAccessError{Status: http.StatusBadRequest, Message: "Выберите действующего игрока."}
	}
	members := Properties{}
	for _, s := range enc.MemberUserIDs {
		if id, err := uuid.Parse(strings.TrimSpace(s)); err == nil && id != target {
			members = append(members, id.String())
		}
	}
	enc.MemberUserIDs = members
	state["inviteGeneration"] = uuid.NewString()
	for _, actor := range actors {
		if actor.ControllerUserID != target {
			continue
		}
		if actor.IsCharacter {
			req.Remove = append(req.Remove, actor.ActorID)
		} else {
			assign(actor.ActorID, nil)
		}
	}
	return nil
}

// Emit the resulting absolute index as part of the op, so older clients also
// keep the current actor or move to the next surviving one.
func normalizeEncounterTurn(state JSONMap, combatants []map[string]interface{}, req *ApplyRequest) error {
	removed := make(map[string]bool, len(req.Remove))
	for _, id := range req.Remove {
		removed[id] = true
	}
	count := len(combatants) - len(removed) + len(req.Add)
	if req.ActiveIndex != nil {
		if *req.ActiveIndex < 0 || *req.ActiveIndex >= max(1, count) {
			return &encounterAccessError{Status: http.StatusBadRequest, Message: "Выбранный ход за пределами списка участников."}
		}
		return nil
	}
	current, _ := state["activeIndex"].(float64)
	index := int(current)
	for i, actor := range combatants {
		id, _ := actor["actorId"].(string)
		if i < int(current) && removed[id] {
			index--
		}
	}
	index = max(0, min(index, count-1))
	if len(removed) > 0 || index != int(current) {
		req.ActiveIndex = &index
	}
	return nil
}
