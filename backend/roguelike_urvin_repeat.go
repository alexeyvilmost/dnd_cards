package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// ModeRules is frozen, server-only and survives checkpoint replacement. This
// optional field is not part of UrvinDefinition or the U1 challenge recipe.
const urvinStartKey = "private_start_v1"

func saveUrvinStart(run *RoguelikeRun, initial []CharacterV3) error {
	members := make([]any, 0, len(initial))
	for _, source := range initial {
		// Retain only the build. Do not copy portraits, biography, identity,
		// session state, runtime resources, external grants or template ownership.
		source.AvatarURL, source.Description, source.Notes = "", "", ""
		snapshot, err := templateSnapshot(source)
		if err != nil {
			return err
		}
		for _, key := range []string{"avatar_url", "description", "notes", "active_effects", "turn_state", "resources", "current_hp"} {
			delete(snapshot, key)
		}
		rules, _ := combatWireMap(snapshot["rule_state"])
		input, _ := combatWireMap(rules["itemFeatRuleInput"])
		draft, _ := combatWireMap(input["draft"])
		for _, key := range []string{"avatarUrl", "avatar_url", "description", "notes"} {
			delete(draft, key)
		}
		members = append(members, snapshot)
	}
	run.ModeRules[urvinStartKey] = members
	return nil
}

func canRepeatUrvinStart(run *RoguelikeRun) bool {
	if run.Mode != urvinMode || run.Phase != RoguelikePhaseEnded || run.DeletedAt.Valid ||
		(run.Status != RoguelikeStatusVictory && run.Status != RoguelikeStatusDefeat && run.Status != "abandoned") || run.Journey["challenge_code"] != nil {
		return false
	}
	members, ok := run.ModeRules[urvinStartKey].([]any)
	if !ok || len(members) == 0 || len(members) > 6 || len(members) != roguelikePartySize(run) || len(members) != len(roguelikeCharacters(run)) {
		return false
	}
	for i, hero := range roguelikeCharacters(run) {
		if hero == nil || hero.UserID != run.UserID || hero.CharacterType != "dungeon_crawl" || hero.DeletedAt.Valid {
			return false
		}
		if _, ok := combatWireMap(members[i]); !ok {
			return false
		}
	}
	return true
}

func (rc *RoguelikeController) repeatUrvinStart(c *gin.Context, owner uuid.UUID, request CreateRoguelikeRunRequest) {
	if request.RepeatRunID == nil || *request.RepeatRunID == uuid.Nil || request.CommandID == uuid.Nil ||
		request.SourceCharacterID != uuid.Nil || len(request.SourceCharacterIDs) > 0 || len(request.Templates) > 0 ||
		request.Mode != "" || request.AuraID != "" || request.Difficulty != "" || request.Challenge || request.ChallengeCode != "" {
		writeRoguelikeError(c, roguelikeError(400, "invalid_repeat", "Для повтора укажите только забег и номер команды"))
		return
	}
	source := *request.RepeatRunID
	// Only the new run's identity is deterministic. Its route, combat rolls and
	// character IDs use the normal independent sources of randomness.
	id := uuid.NewSHA1(uuid.NameSpaceOID, []byte("urvin-start-v1:"+owner.String()+":"+source.String()+":"+request.CommandID.String()))
	err := rc.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		return restoreUrvinStart(tx, owner, source, id)
	})
	if err != nil {
		writeRoguelikeError(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"run_id": id})
}

func restoreUrvinStart(tx *gorm.DB, owner, source, id uuid.UUID) error {
	// Serialize repeats and deletion on the source row. Never write to the old
	// run, its receipt/event stream, its source sheets or its checkpoint.
	var previous RoguelikeRun
	unavailable := roguelikeError(404, "run_not_found", "Забег недоступен")
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Select("id", "user_id", "mode", "phase", "status", "party", "character_id", "source_character_id", "mode_rules", "journey").Where("id = ? AND user_id = ? AND mode = ?", source, owner, urvinMode).First(&previous).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return unavailable
	}
	if err != nil {
		return err
	}
	if err = loadRoguelikeParty(tx, &previous, true); err != nil {
		return unavailable
	}
	var existing RoguelikeRun
	err = tx.Unscoped().Select("id", "user_id", "mode", "deleted_at").Where("id = ?", id).First(&existing).Error
	if err == nil {
		if existing.DeletedAt.Valid || existing.UserID != owner || existing.Mode != urvinMode {
			return unavailable
		}
		return nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return err
	}
	invalid := roguelikeError(409, "repeat_unavailable", "Сохранённый старт недоступен. Выберите состав заново.")
	if !canRepeatUrvinStart(&previous) {
		return invalid
	}
	journey, err := urvinJourney(&previous)
	if err != nil || journey.ChallengeCode != "" || journey.Aura.ID == "" {
		return invalid
	}
	request := CreateRoguelikeRunRequest{Mode: urvinMode, AuraID: journey.Aura.ID, Difficulty: journey.Difficulty}
	if err = prepareUrvinRequest(tx, &request); err != nil {
		return err
	}
	var ids []uuid.UUID
	sources := map[uuid.UUID]CharacterV3{}
	fromTemplate := map[uuid.UUID]bool{}
	var templates []CharacterTemplate
	cards := map[string]bool{}
	for _, raw := range previous.ModeRules[urvinStartKey].([]any) {
		snapshot, _ := combatWireMap(raw)
		name, _ := snapshot["name"].(string)
		name = strings.TrimSpace(name)
		level, _ := numberFromJSON(snapshot["level"])
		if name == "" || level < 1 {
			return invalid
		}
		template := CharacterTemplate{Character: snapshot}
		hero, err := characterFromTemplate(template, owner, name)
		if err != nil {
			return invalid
		}
		hero.SourceTemplateID = nil
		if err = validateRoguelikeSource(tx, &hero, owner); err != nil {
			return invalid
		}
		if err = validateCharacterSubclassOwnership(tx, hero); err != nil {
			return invalid
		}
		if err = validateNewCharacterSpellAcquisitions(tx, nil, hero.SpellIDs, hero.ResolvedChoices); err != nil {
			return invalid
		}
		if hero.LineageID != nil {
			if child, parseErr := uuid.Parse(*hero.LineageID); parseErr == nil {
				var subrace Race
				if hero.RaceID == nil || tx.Select("id").First(&subrace, "id = ? AND parent_race_id = ?", child, *hero.RaceID).Error != nil {
					return invalid
				}
			}
		}
		items, err := roguelikeItemOwnership(hero.Equipment, hero.InventoryItems)
		if err != nil {
			return invalid
		}
		for card := range items {
			cards[card] = true
		}
		templates = append(templates, template)
		ids = append(ids, hero.ID)
		sources[hero.ID] = hero
		fromTemplate[hero.ID] = true
	}
	// A new run cannot inherit a private item grant on another sheet. Recheck
	// visibility in today's catalog, independent of the original sheet's life.
	if len(cards) > 0 {
		refs := make([]string, 0, len(cards))
		for card := range cards {
			refs = append(refs, card)
		}
		var allowed int64
		if err = playerItemLibraryQuery(tx.Model(&Card{})).Where("cards.id IN ?", refs).Count(&allowed).Error; err != nil {
			return err
		}
		if allowed != int64(len(refs)) {
			return invalid
		}
	}
	// Resolve direct references and aliases using the canonical loader. The
	// current catalog is authoritative. A missing dependency aborts the start.
	if err = encodeUrvinLoadouts(tx.Omit("ImageURL", "TokenURL", "ImageGenerationPrompt").Session(&gorm.Session{}), templates, json.NewEncoder(io.Discard)); err != nil {
		return invalid
	}
	_, err = startRoguelikeParty(tx, owner, id, ids, sources, fromTemplate, request)
	return err
}
