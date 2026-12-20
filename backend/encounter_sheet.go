package main

import (
	"errors"
	"net/http"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// Only the owning player may combine a board change with a private sheet
// change. A GM's ability to edit hit points never grants access to resources.
// The room and linked characters are already locked in encounter Apply.
func applyEncounterSheet(tx *gorm.DB, room, caller uuid.UUID, actors map[string]encounterActorAccess, characters map[uuid.UUID]CharacterV3, req ApplyRequest, admin bool) error {
	sheet := req.Sheet
	if sheet == nil {
		return nil
	}
	bad := &encounterAccessError{Status: http.StatusBadRequest, Message: "Для изменения листа укажите одну правку своего персонажа и обе версии."}
	if len(req.Patches) != 1 || req.Decision != nil || req.AssignCreature != nil || req.RevokeUserID != nil ||
		len(req.Remove)+len(req.Add)+len(req.Events)+len(req.Log) > 0 || req.Round != nil || req.ActiveIndex != nil {
		return bad
	}
	p := req.Patches[0]
	actor := actors[p.ActorID]
	locked := characters[sheet.CharacterID]
	if !actor.IsCharacter || actor.CharacterID != sheet.CharacterID || actor.ControllerUserID != caller || locked.UserID != caller {
		return &encounterAccessError{Status: http.StatusForbidden, Message: "Изменять лист в бою может только владелец персонажа."}
	}
	if locked.CurrentEncounterID == nil || *locked.CurrentEncounterID != room || locked.CharacterType == "dungeon_crawl" || characterSaleCombatActive(locked.TurnState) {
		return &encounterAccessError{Status: http.StatusConflict, Message: "Персонаж больше не доступен для этого боя."}
	}
	for field := range p.Set {
		if field != "hp" && field != "temp" && field != "activeEffects" {
			return bad
		}
	}
	patch := sheet.Patch
	if len(p.Set) == 0 || patch.ExpectedRuntimeRevision == nil || *patch.ExpectedRuntimeRevision < 0 ||
		patch.CurrentHP != nil || patch.ActiveEffects != nil || (patch.MaxHP != nil && (*patch.MaxHP < 0 || *patch.MaxHP > maxEncounterRuntimeValue)) {
		return bad
	}
	if patch.TurnState != nil {
		if _, duplicate := (*patch.TurnState)["temp_hp"]; duplicate || characterSaleCombatActive(patch.TurnState) {
			return bad
		}
	}
	for key, value := range map[string]*JSONMap{
		"resources": patch.Resources, "max_resources": patch.MaxResources, "turn_state": patch.TurnState, "currency": patch.Currency,
	} {
		if err := validateRuntimeCommandMap(key, value); err != nil {
			return err
		}
	}
	if err := validateRuntimeCommandInventoryRows(patch.InventoryItems); err != nil {
		return err
	}
	if err := validateRuntimeEquipmentMap(patch.Equipment); err != nil {
		return err
	}
	updates, err := prepareLockedRuntimeUpdates(tx, locked, patch, nil, admin)
	if err != nil || len(updates) == 0 {
		return err
	}
	// No revision increment here: the mandatory combatant patch writes HP,
	// effects or temporary HP and advances the revision once in this same
	// transaction. Any failure, including journal or receipt, rolls both back.
	result := tx.Model(&CharacterV3{}).Where("id = ? AND user_id = ? AND current_encounter_id = ? AND runtime_revision = ?",
		locked.ID, caller, room, *patch.ExpectedRuntimeRevision).Updates(updates)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return &encounterAccessError{Status: http.StatusConflict, Message: "Обновите лист перед повторным подтверждением."}
	}
	return nil
}

// A replay returns the current owned sheet, never a private snapshot retained
// in the room journal or a stale copy from a previous character owner.
func readEncounterSheet(tx *gorm.DB, room, caller uuid.UUID, change *EncounterSheetChange) (*CharacterV3, error) {
	var full CharacterV3
	err := tx.Preload("User").Preload("Group").Where("id = ? AND user_id = ? AND current_encounter_id = ?",
		change.CharacterID, caller, room).First(&full).Error
	if errors.Is(err, gorm.ErrRecordNotFound) || (err == nil && (full.User.ID != caller || full.User.Username == legacyPublicUsername)) {
		return nil, &encounterAccessError{Status: http.StatusForbidden, Message: "Нет доступа к листу в этом бою."}
	}
	if err != nil {
		return nil, err
	}
	full.AccessMode = characterV3AccessOwner
	return &full, nil
}
