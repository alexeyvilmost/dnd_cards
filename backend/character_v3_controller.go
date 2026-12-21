package main

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// CharacterV3Controller — контроллер персонажей V3 (сущностно-ориентированное хранение).
type CharacterV3Controller struct {
	db *gorm.DB
}

func NewCharacterV3Controller(db *gorm.DB) *CharacterV3Controller {
	return &CharacterV3Controller{db: db}
}

const legacyPublicUsername = "public"

const (
	characterV3AccessOwner                = "owner"
	characterV3AccessLegacyPublicReadonly = "legacy_public_readonly"
)

var (
	errCharacterV3OwnerChanged = errors.New("character owner row changed")
	errCharacterV3InEncounter  = errors.New("character is linked to an encounter")
)

func cloneJSONMapValue(value *JSONMap) JSONMap {
	cloned := JSONMap{}
	if value == nil {
		return cloned
	}
	for key, item := range *value {
		cloned[key] = item
	}
	return cloned
}

// runtimeUpdatesForLockedCharacter builds a field-level PATCH after the row
// lock has established whether encounter runtime owns HP/effects/temp HP.
// Other runtime fields (including other turn_state keys) remain independently
// editable while the character participates in an encounter.
func runtimeUpdatesForLockedCharacter(character CharacterV3, req PatchCharacterRuntimeRequest, dormantItemPools ...map[string]bool) map[string]interface{} {
	updates := make(map[string]interface{})
	linked := character.CurrentEncounterID != nil
	if req.CurrentHP != nil && !linked {
		updates["current_hp"] = *req.CurrentHP
	}
	if req.MaxHP != nil {
		updates["max_hp"] = *req.MaxHP
		if !linked && *req.MaxHP > 0 && *req.MaxHP != character.MaxHP {
			updates["current_hp"] = characterCurrentHPForMaximum(character.CurrentHP, character.MaxHP, *req.MaxHP)
		}
	}
	if req.Equipment != nil {
		updates["equipment"] = req.Equipment
	}
	if req.InventoryItems != nil {
		updates["inventory_items"] = req.InventoryItems
	}
	var dormantPools map[string]bool
	if len(dormantItemPools) > 0 {
		dormantPools = dormantItemPools[0]
	}
	if resources := reconcileCharacterResourceCapacities(character, req, dormantPools); resources != nil {
		updates["resources"] = resources
	}
	if req.MaxResources != nil {
		updates["max_resources"] = req.MaxResources
	}
	if req.ActiveEffects != nil && !linked {
		updates["active_effects"] = req.ActiveEffects
	}
	if req.TurnState != nil {
		turnState := cloneJSONMapValue(req.TurnState)
		if linked {
			currentTurnState := cloneJSONMapValue(character.TurnState)
			if tempHP, exists := currentTurnState["temp_hp"]; exists {
				turnState["temp_hp"] = tempHP
			} else {
				delete(turnState, "temp_hp")
			}
		}
		updates["turn_state"] = &turnState
	}
	if req.Currency != nil {
		updates["currency"] = req.Currency
	}
	return updates
}

type characterV3AccessMode int

const (
	characterV3Read characterV3AccessMode = iota
	characterV3Write
)

// requireCharacterV3UserID is defense in depth for direct controller calls.
// Production routes also run StrictAuthMiddleware, so an absent/invalid JWT is
// rejected before the controller and can never become the shared public user.
func requireCharacterV3UserID(c *gin.Context) (uuid.UUID, bool) {
	userID, err := GetCurrentUserID(c)
	if err != nil || userID == uuid.Nil {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "требуется авторизация"})
		return uuid.Nil, false
	}
	return userID, true
}

// loadCharacterV3ForAccess implements the migration-period access policy:
// owners and administrators have full access; authenticated users may read
// legacy rows owned by the historical `public` account; every other
// cross-user access is forbidden.
func (cc *CharacterV3Controller) loadCharacterV3ForAccess(
	c *gin.Context,
	characterID uuid.UUID,
	userID uuid.UUID,
	mode characterV3AccessMode,
) (*CharacterV3, bool) {
	var character CharacterV3
	result := cc.db.Preload("User").Preload("Group").First(&character, "id = ?", characterID)
	if result.Error != nil {
		if errors.Is(result.Error, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusNotFound, gin.H{"error": "персонаж не найден"})
		} else {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка получения персонажа"})
		}
		return nil, false
	}
	if isCharacterV3Administrator(c) {
		// Administrators opening a direct link get the same editor behavior as
		// the owner. The caller identity remains unchanged for audit/idempotency.
		character.AccessMode = characterV3AccessOwner
		return &character, true
	}
	if character.User.Username == legacyPublicUsername {
		if mode == characterV3Read {
			character.AccessMode = characterV3AccessLegacyPublicReadonly
			return &character, true
		}
		c.JSON(http.StatusForbidden, gin.H{
			"error": "legacy public персонаж доступен только для чтения",
		})
		return nil, false
	}
	if character.UserID == userID {
		character.AccessMode = characterV3AccessOwner
		return &character, true
	}
	c.JSON(http.StatusForbidden, gin.H{"error": "нет доступа к персонажу"})
	return nil, false
}

// isCharacterV3Administrator matches the administrator capability shown in the
// account UI: either the persistent user role or the server-side content-admin
// allowlist. Client-supplied roles are never consulted.
func isCharacterV3Administrator(c *gin.Context) bool {
	return canManageEntityTags(c)
}

// characterV3OwnerScope restricts ordinary callers to their own rows while
// allowing the server-verified administrator to act on a directly addressed
// character. It never trusts a client-supplied user ID or access mode.
func characterV3OwnerScope(query *gorm.DB, c *gin.Context, userID uuid.UUID) *gorm.DB {
	if isCharacterV3Administrator(c) {
		return query
	}
	return query.Where("user_id = ?", userID)
}

func (cc *CharacterV3Controller) rejectLegacyPublicIdentity(c *gin.Context, userID uuid.UUID) bool {
	var count int64
	if err := cc.db.Model(&User{}).
		Where("id = ? AND username = ?", userID, legacyPublicUsername).
		Count(&count).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка проверки владельца персонажа"})
		return true
	}
	if count > 0 {
		c.JSON(http.StatusForbidden, gin.H{"error": "legacy public профиль доступен только для чтения"})
		return true
	}
	return false
}

// applyCharacterV3Defaults проставляет разумные значения по умолчанию.
func applyCharacterV3Defaults(ch *CharacterV3) {
	if ch.SystemID == "" {
		ch.SystemID = DefaultCharacterSystemID
	}
	if ch.RulesetVersion == "" {
		ch.RulesetVersion = DefaultCharacterRuleset
	}
	if ch.CharacterType == "" {
		ch.CharacterType = DefaultCharacterType
	}
	if ch.CharacterSchemaVersion <= 0 {
		ch.CharacterSchemaVersion = CurrentCharacterSchemaVersion
	}
	if ch.Level <= 0 {
		ch.Level = 1
	}
	if ch.ClassID != nil && (ch.ClassLevels == nil || len(*ch.ClassLevels) == 0) {
		levels := JSONMap{ch.ClassID.String(): ch.Level}
		ch.ClassLevels = &levels
	}
	if ch.ClassID != nil && (ch.SubclassIDs == nil || len(*ch.SubclassIDs) == 0) && ch.ResolvedChoices != nil {
		if raw, ok := (*ch.ResolvedChoices)["builder:subclass"].([]interface{}); ok && len(raw) > 0 {
			if subclassID, ok := raw[0].(string); ok && subclassID != "" {
				values := JSONMap{ch.ClassID.String(): subclassID}
				ch.SubclassIDs = &values
			}
		}
	}
	if ch.Speed <= 0 {
		ch.Speed = 30
	}
	if ch.ProficiencyBonus <= 0 {
		ch.ProficiencyBonus = 2
	}
	if ch.ArmorClass <= 0 {
		ch.ArmorClass = 10
	}
	if ch.PassivePerception <= 0 {
		ch.PassivePerception = 10
	}
}

func validateCharacterSubclassOwnership(db *gorm.DB, character CharacterV3) error {
	if err := validateCharacterSubclassIDs(character); err != nil {
		return err
	}
	if character.ClassLevels != nil {
		for rawClassID, rawClassLevel := range *character.ClassLevels {
			classID := uuid.MustParse(rawClassID)
			var parent Class
			if err := db.Where("id = ?", classID).First(&parent).Error; err != nil {
				return fmt.Errorf("load subclass owner %s: %w", classID, err)
			}
			threshold := 3
			if parent.SubclassLevel != nil && *parent.SubclassLevel > 0 {
				threshold = *parent.SubclassLevel
			}
			classLevel, _ := numericJSONValue(rawClassLevel)
			if err := validateRequiredSubclassSelection(character, rawClassID, int(classLevel), threshold); err != nil {
				return err
			}
		}
	}
	if character.SubclassIDs == nil {
		return nil
	}
	for rawClassID, rawSubclassID := range *character.SubclassIDs {
		classID := uuid.MustParse(rawClassID)
		subclassID := uuid.MustParse(rawSubclassID.(string))
		var parent, subclass Class
		if err := db.Where("id = ?", classID).First(&parent).Error; err != nil {
			return fmt.Errorf("load subclass owner %s: %w", classID, err)
		}
		if err := db.Where("id = ?", subclassID).First(&subclass).Error; err != nil {
			return fmt.Errorf("load subclass %s: %w", subclassID, err)
		}
		if subclass.IsSubclass == nil || !*subclass.IsSubclass || subclass.ParentClassID == nil || *subclass.ParentClassID != classID {
			return fmt.Errorf("subclass %s does not belong to class %s", subclassID, classID)
		}
		threshold := 3
		if parent.SubclassLevel != nil && *parent.SubclassLevel > 0 {
			threshold = *parent.SubclassLevel
		}
		classLevel, _ := numericJSONValue((*character.ClassLevels)[rawClassID])
		if int(classLevel) < threshold {
			return fmt.Errorf("subclass %s requires class %s level %d", subclassID, classID, threshold)
		}
	}
	return nil
}

func validateRequiredSubclassSelection(character CharacterV3, classID string, classLevel, threshold int) error {
	if classLevel < threshold {
		return nil
	}
	if character.SubclassIDs == nil {
		return fmt.Errorf("class %s requires a subclass at level %d", classID, threshold)
	}
	rawSubclassID, exists := (*character.SubclassIDs)[classID]
	if !exists {
		return fmt.Errorf("class %s requires a subclass at level %d", classID, threshold)
	}
	subclassID, ok := rawSubclassID.(string)
	if !ok || strings.TrimSpace(subclassID) == "" {
		return fmt.Errorf("class %s requires a subclass at level %d", classID, threshold)
	}
	return nil
}

func numericJSONValue(value interface{}) (float64, bool) {
	switch typed := value.(type) {
	case float64:
		return typed, true
	case int:
		return float64(typed), true
	default:
		return 0, false
	}
}

// CreateCharacterV3 создаёт нового персонажа V3.
func (cc *CharacterV3Controller) CreateCharacterV3(c *gin.Context) {
	userID, ok := requireCharacterV3UserID(c)
	if !ok {
		return
	}
	if cc.rejectLegacyPublicIdentity(c, userID) {
		return
	}

	var req CreateCharacterV3Request
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "неверные данные запроса", "details": err.Error()})
		return
	}
	systemID, rulesetVersion, characterType, schemaVersion := requestedCharacterMetadata(
		req.SystemID,
		req.RulesetVersion,
		req.CharacterType,
		req.CharacterSchemaVersion,
	)
	if err := validateNewCharacterMetadata(systemID, rulesetVersion, characterType, schemaVersion); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "неверные метаданные персонажа", "details": err.Error()})
		return
	}

	character := CharacterV3{
		UserID:                   userID,
		Name:                     req.Name,
		AvatarURL:                req.AvatarURL,
		Description:              req.Description,
		Notes:                    req.Notes,
		SystemID:                 systemID,
		RulesetVersion:           rulesetVersion,
		CharacterType:            characterType,
		CharacterSchemaVersion:   schemaVersion,
		RaceID:                   req.RaceID,
		LineageID:                req.LineageID,
		ClassID:                  req.ClassID,
		ClassLevels:              req.ClassLevels,
		SubclassIDs:              req.SubclassIDs,
		BackgroundID:             req.BackgroundID,
		Level:                    req.Level,
		FeatIDs:                  req.FeatIDs,
		SpellIDs:                 req.SpellIDs,
		ActionIDs:                req.ActionIDs,
		EffectIDs:                req.EffectIDs,
		ResourceIDs:              req.ResourceIDs,
		Abilities:                req.Abilities,
		SkillProficiencies:       req.SkillProficiencies,
		SkillExpertise:           req.SkillExpertise,
		SavingThrowProficiencies: req.SavingThrowProficiencies,
		ToolProficiencies:        req.ToolProficiencies,
		ToolExpertise:            req.ToolExpertise,
		Languages:                req.Languages,
		ResolvedChoices:          req.ResolvedChoices,
		RuleState:                req.RuleState,
		MaxHP:                    req.MaxHP,
		CurrentHP:                req.CurrentHP,
		Speed:                    req.Speed,
		ProficiencyBonus:         req.ProficiencyBonus,
		ArmorClass:               req.ArmorClass,
		InitiativeBonus:          req.InitiativeBonus,
		PassivePerception:        req.PassivePerception,
		Equipment:                req.Equipment,
		InventoryItems:           req.InventoryItems,
		Resources:                req.Resources,
		MaxResources:             req.MaxResources,
		ActiveEffects:            req.ActiveEffects,
		TurnState:                req.TurnState,
		Currency:                 req.Currency,
	}
	applyCharacterV3Defaults(&character)
	if err := validateCharacterClassLevels(character); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "неверные уровни классов", "details": err.Error()})
		return
	}
	if err := validateCharacterSubclassOwnership(cc.db, character); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "неверные подклассы", "details": err.Error()})
		return
	}

	tx := cc.db.Begin()
	if tx.Error != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка начала создания персонажа"})
		return
	}
	defer tx.Rollback()

	if err := validateNewCharacterSpellAcquisitions(tx, nil, character.SpellIDs, character.ResolvedChoices); err != nil {
		writeCharacterRuntimeCommandError(c, err)
		return
	}
	if err := tx.Create(&character).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка создания персонажа", "details": err.Error()})
		return
	}
	if err := grantOrdinaryCharacterItems(tx, character, character.Equipment, character.InventoryItems, canManageEntityTags(c)); err != nil {
		writeCharacterRuntimeCommandError(c, err)
		return
	}

	var full CharacterV3
	if err := tx.Preload("User").Preload("Group").First(&full, character.ID).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка получения данных персонажа"})
		return
	}
	if err := tx.Commit().Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка завершения создания персонажа"})
		return
	}
	full.AccessMode = characterV3AccessOwner
	c.JSON(http.StatusCreated, full)
}

// GetCharactersV3 возвращает список персонажей V3 текущего пользователя.
func (cc *CharacterV3Controller) GetCharactersV3(c *gin.Context) {
	userID, ok := requireCharacterV3UserID(c)
	if !ok {
		return
	}

	if c.Query("fields") == "preview" {
		var previews []CharacterV3Preview
		if err := cc.db.Model(&CharacterV3{}).
			Select("id, name, avatar_url, system_id, ruleset_version, character_type, race_id, class_id, level, max_hp, current_hp, current_encounter_id").
			Where("characters_v3.user_id = ?", userID).
			Order("characters_v3.created_at DESC").Scan(&previews).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка получения списка персонажей"})
			return
		}
		for index := range previews {
			previews[index].AccessMode = characterV3AccessOwner
		}
		runIndices := map[uuid.UUID]int{}
		for index, preview := range previews {
			if preview.CharacterType == "dungeon_crawl" {
				runIndices[preview.ID] = index
			}
		}
		if len(runIndices) > 0 {
			var runs []RoguelikeRun
			if err := cc.db.Select("id", "character_id", "source_character_id", "party").Where("user_id = ?", userID).Find(&runs).Error; err != nil {
				c.JSON(500, gin.H{"error": "ошибка получения забегов персонажей"})
				return
			}
			for _, run := range runs {
				for _, member := range roguelikePartyMembers(&run) {
					if index, ok := runIndices[member.CharacterID]; ok {
						id := run.ID
						previews[index].RoguelikeRunID = &id
					}
				}
			}
		}
		c.JSON(http.StatusOK, previews)
		return
	}

	var characters []CharacterV3
	if err := cc.db.Preload("User").Preload("Group").
		Where("characters_v3.user_id = ?", userID).
		Order("characters_v3.created_at DESC").Find(&characters).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка получения списка персонажей"})
		return
	}
	for index := range characters {
		characters[index].AccessMode = characterV3AccessOwner
	}
	c.JSON(http.StatusOK, characters)
}

// GetCharacterV3 возвращает персонажа V3 по ID (в рамках текущего пользователя).
func (cc *CharacterV3Controller) GetCharacterV3(c *gin.Context) {
	userID, ok := requireCharacterV3UserID(c)
	if !ok {
		return
	}

	characterID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "неверный ID персонажа"})
		return
	}

	character, allowed := cc.loadCharacterV3ForAccess(c, characterID, userID, characterV3Read)
	if !allowed {
		return
	}
	c.JSON(http.StatusOK, character)
}

// UpdateCharacterV3 обновляет персонажа V3 (полная замена полей черновика).
func (cc *CharacterV3Controller) UpdateCharacterV3(c *gin.Context) {
	userID, ok := requireCharacterV3UserID(c)
	if !ok {
		return
	}

	characterID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "неверный ID персонажа"})
		return
	}

	character, allowed := cc.loadCharacterV3ForAccess(c, characterID, userID, characterV3Write)
	if !allowed {
		return
	}

	var req UpdateCharacterV3Request
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "неверные данные запроса", "details": err.Error()})
		return
	}
	if err := validateCharacterMetadataUpdate(*character, req); err != nil {
		c.JSON(http.StatusConflict, gin.H{"error": "нельзя изменить принадлежность персонажа", "details": err.Error()})
		return
	}
	classLevelCandidate := *character
	classLevelCandidate.ClassID = req.ClassID
	classLevelCandidate.Level = req.Level
	if req.ClassLevels != nil {
		classLevelCandidate.ClassLevels = req.ClassLevels
	}
	if req.SubclassIDs != nil {
		classLevelCandidate.SubclassIDs = req.SubclassIDs
	}
	applyCharacterV3Defaults(&classLevelCandidate)
	if err := validateCharacterClassLevels(classLevelCandidate); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "неверные уровни классов", "details": err.Error()})
		return
	}
	if err := validateCharacterSubclassOwnership(cc.db, classLevelCandidate); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "неверные подклассы", "details": err.Error()})
		return
	}

	var full CharacterV3
	txErr := cc.db.Transaction(func(tx *gorm.DB) error {
		var roguelikeRun *RoguelikeRun
		var locked CharacterV3
		if err := characterV3OwnerScope(tx.Clauses(clause.Locking{Strength: "UPDATE"}), c, userID).
			Where("id = ?", characterID).First(&locked).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errCharacterV3OwnerChanged
			}
			return err
		}
		if locked.CharacterType == "dungeon_crawl" {
			run, authErr := authorizeRoguelikeCharacterMutation(
				tx, locked, locked.UserID, c.GetHeader(roguelikeRunHeader), c.GetHeader(roguelikeIntentHeader),
			)
			if authErr != nil {
				return authErr
			}
			isNextLevel := run != nil && req.Level == locked.Level+1
			isPendingRetry := run != nil && req.Level == locked.Level && run.PendingLevel == req.Level
			if run == nil || (!isNextLevel && !isPendingRetry) || req.Level > 5 || req.Level > roguelikeLevelForXP(run.Experience) {
				return &characterRuntimeCommandError{
					Status: http.StatusConflict, Code: "roguelike_level_up_forbidden",
					Message:     "этот уровень ещё не заработан или выбран неверный уровень",
					CharacterID: locked.ID.String(),
				}
			}
			if req.ClassID == nil || locked.ClassID == nil || *req.ClassID != *locked.ClassID {
				return &characterRuntimeCommandError{
					Status: http.StatusConflict, Code: "roguelike_class_change_forbidden",
					Message:     "в забеге нельзя сменить класс или взять мультикласс",
					CharacterID: locked.ID.String(),
				}
			}
			if err := validateRoguelikeLevelChoiceReplacements(tx, locked, req.ResolvedChoices, req.Level); err != nil {
				return err
			}
			roguelikeRun = run
		}

		if err := validateNewCharacterSpellAcquisitions(tx, &locked, req.SpellIDs, req.ResolvedChoices); err != nil {
			return err
		}
		if req.Name != "" {
			locked.Name = req.Name
		}
		locked.AvatarURL = req.AvatarURL
		locked.Description = req.Description
		locked.Notes = req.Notes
		locked.RaceID = req.RaceID
		locked.LineageID = req.LineageID
		locked.ClassID = req.ClassID
		if req.ClassLevels != nil {
			locked.ClassLevels = req.ClassLevels
		}
		if req.SubclassIDs != nil {
			locked.SubclassIDs = req.SubclassIDs
		}
		locked.BackgroundID = req.BackgroundID
		locked.Level = req.Level
		locked.FeatIDs = req.FeatIDs
		locked.SpellIDs = req.SpellIDs
		locked.ActionIDs = req.ActionIDs
		locked.EffectIDs = req.EffectIDs
		locked.ResourceIDs = req.ResourceIDs
		locked.Abilities = req.Abilities
		locked.SkillProficiencies = req.SkillProficiencies
		locked.SkillExpertise = req.SkillExpertise
		locked.SavingThrowProficiencies = req.SavingThrowProficiencies
		locked.ToolProficiencies = req.ToolProficiencies
		locked.ToolExpertise = req.ToolExpertise
		locked.Languages = req.Languages
		locked.ResolvedChoices = req.ResolvedChoices
		locked.RuleState = req.RuleState
		previousMaxHP, previousCurrentHP := locked.MaxHP, locked.CurrentHP
		locked.MaxHP = req.MaxHP
		if locked.CurrentEncounterID == nil {
			if req.MaxHP > 0 {
				locked.CurrentHP = characterCurrentHPForMaximum(previousCurrentHP, previousMaxHP, req.MaxHP)
			} else {
				locked.CurrentHP = req.CurrentHP
			}
		}
		locked.Speed = req.Speed
		locked.ProficiencyBonus = req.ProficiencyBonus
		locked.ArmorClass = req.ArmorClass
		locked.InitiativeBonus = req.InitiativeBonus
		locked.PassivePerception = req.PassivePerception
		applyCharacterV3Defaults(&locked)
		if err := validateCharacterClassLevels(locked); err != nil {
			return err
		}
		if err := validateCharacterSubclassIDs(locked); err != nil {
			return err
		}

		result := characterV3OwnerScope(tx.Model(&CharacterV3{}), c, userID).
			Where("id = ?", characterID).
			Updates(map[string]interface{}{
				"name":                       locked.Name,
				"avatar_url":                 locked.AvatarURL,
				"description":                locked.Description,
				"notes":                      locked.Notes,
				"race_id":                    locked.RaceID,
				"lineage_id":                 locked.LineageID,
				"class_id":                   locked.ClassID,
				"class_levels":               locked.ClassLevels,
				"subclass_ids":               locked.SubclassIDs,
				"background_id":              locked.BackgroundID,
				"level":                      locked.Level,
				"feat_ids":                   locked.FeatIDs,
				"spell_ids":                  locked.SpellIDs,
				"action_ids":                 locked.ActionIDs,
				"effect_ids":                 locked.EffectIDs,
				"resource_ids":               locked.ResourceIDs,
				"abilities":                  locked.Abilities,
				"skill_proficiencies":        locked.SkillProficiencies,
				"skill_expertise":            locked.SkillExpertise,
				"saving_throw_proficiencies": locked.SavingThrowProficiencies,
				"tool_proficiencies":         locked.ToolProficiencies,
				"tool_expertise":             locked.ToolExpertise,
				"languages":                  locked.Languages,
				"resolved_choices":           locked.ResolvedChoices,
				"rule_state":                 locked.RuleState,
				"max_hp":                     locked.MaxHP,
				"current_hp":                 locked.CurrentHP,
				"speed":                      locked.Speed,
				"proficiency_bonus":          locked.ProficiencyBonus,
				"armor_class":                locked.ArmorClass,
				"initiative_bonus":           locked.InitiativeBonus,
				"passive_perception":         locked.PassivePerception,
				"runtime_revision":           locked.RuntimeRevision + 1,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return errCharacterV3OwnerChanged
		}
		if roguelikeRun != nil {
			if err := tx.Model(&RoguelikeRun{}).Where("id = ?", roguelikeRun.ID).
				Update("pending_level", req.Level).Error; err != nil {
				return err
			}
		}
		return tx.Preload("User").Preload("Group").First(&full, locked.ID).Error
	})
	if errors.Is(txErr, errCharacterV3OwnerChanged) {
		c.JSON(http.StatusConflict, gin.H{"error": "владелец персонажа изменился; повторите запрос"})
		return
	}
	var roguelikeConflict *characterRuntimeCommandError
	if errors.As(txErr, &roguelikeConflict) {
		writeCharacterRuntimeCommandError(c, txErr)
		return
	}
	if txErr != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка обновления персонажа", "details": txErr.Error()})
		return
	}
	full.AccessMode = characterV3AccessOwner
	c.JSON(http.StatusOK, full)
}

// DeleteCharacterV3 hides the owned sheet while retaining historical references.
func (cc *CharacterV3Controller) DeleteCharacterV3(c *gin.Context) {
	userID, ok := requireCharacterV3UserID(c)
	if !ok {
		return
	}

	characterID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "неверный ID персонажа"})
		return
	}

	character, allowed := cc.loadCharacterV3ForAccess(c, characterID, userID, characterV3Write)
	if !allowed {
		return
	}
	txErr := cc.db.Transaction(func(tx *gorm.DB) error {
		if character.CharacterType == "dungeon_crawl" {
			removed, err := deleteCharacterRun(tx, characterID, character.UserID)
			if err != nil || removed {
				return err
			}
		}
		var encounter *Encounter
		if character.CurrentEncounterID != nil {
			var row Encounter
			err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&row, "id = ?", *character.CurrentEncounterID).Error
			if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
			if err == nil {
				encounter = &row
			}
		}
		var locked CharacterV3
		if err := characterV3OwnerScope(tx.Clauses(clause.Locking{Strength: "UPDATE"}), c, userID).
			Select("id", "user_id", "current_encounter_id", "character_type").
			Where("id = ?", characterID).
			First(&locked).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errCharacterV3OwnerChanged
			}
			return err
		}
		if (locked.CurrentEncounterID == nil) != (character.CurrentEncounterID == nil) ||
			(locked.CurrentEncounterID != nil && *locked.CurrentEncounterID != *character.CurrentEncounterID) {
			return errCharacterV3InEncounter
		}
		if err := removeDeletedCharacterFromEncounter(tx, encounter, characterID); err != nil {
			return err
		}
		result := characterV3OwnerScope(tx, c, userID).Where("id = ?", characterID).Delete(&CharacterV3{})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return errCharacterV3OwnerChanged
		}
		return nil
	})
	if errors.Is(txErr, errCharacterV3InEncounter) {
		c.JSON(http.StatusConflict, gin.H{"error": "состояние боя изменилось; повторите удаление персонажа"})
		return
	}
	if errors.Is(txErr, errCharacterV3OwnerChanged) {
		c.JSON(http.StatusConflict, gin.H{"error": "владелец персонажа изменился; повторите запрос"})
		return
	}
	var roguelikeConflict *characterRuntimeCommandError
	if errors.As(txErr, &roguelikeConflict) {
		writeCharacterRuntimeCommandError(c, txErr)
		return
	}
	if txErr != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка удаления персонажа"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"message": "персонаж удалён"})
}

// GetCharacterEvents возвращает журнал событий персонажа (новые сверху).
func (cc *CharacterV3Controller) GetCharacterEvents(c *gin.Context) {
	userID, ok := requireCharacterV3UserID(c)
	if !ok {
		return
	}

	characterID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "неверный ID персонажа"})
		return
	}

	if _, allowed := cc.loadCharacterV3ForAccess(c, characterID, userID, characterV3Read); !allowed {
		return
	}

	var events []CharacterEvent
	if err := cc.db.Where("character_id = ?", characterID).Order("ts DESC, created_at DESC").Find(&events).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка получения журнала"})
		return
	}
	c.JSON(http.StatusOK, events)
}

// PostCharacterEvents добавляет пакет событий в журнал персонажа.
func (cc *CharacterV3Controller) PostCharacterEvents(c *gin.Context) {
	userID, ok := requireCharacterV3UserID(c)
	if !ok {
		return
	}

	characterID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "неверный ID персонажа"})
		return
	}

	if _, allowed := cc.loadCharacterV3ForAccess(c, characterID, userID, characterV3Write); !allowed {
		return
	}

	var req BatchCharacterEventsRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "неверные данные запроса", "details": err.Error()})
		return
	}
	if len(req.Events) == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "пустой список событий"})
		return
	}
	if len(req.Events) > 200 {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "в одном пакете допустимо не более 200 событий"})
		return
	}
	for index, item := range req.Events {
		if err := validateCharacterEvent(item.Type, item.Payload); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{
				"error":   "неверное событие журнала",
				"details": fmt.Sprintf("events[%d]: %s", index, err),
			})
			return
		}
	}

	rows := make([]CharacterEvent, 0, len(req.Events))
	now := time.Now()
	tx := cc.db.Begin()
	if tx.Error != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка начала сохранения событий"})
		return
	}
	defer tx.Rollback()
	var lockedCharacter CharacterV3
	if err := characterV3OwnerScope(tx.Clauses(clause.Locking{Strength: "UPDATE"}), c, userID).
		Select("id", "character_type").Where("id = ?", characterID).First(&lockedCharacter).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusConflict, gin.H{"error": "владелец персонажа изменился; повторите запрос"})
		} else {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка проверки владельца персонажа"})
		}
		return
	}
	if lockedCharacter.CharacterType == "dungeon_crawl" {
		c.JSON(http.StatusConflict, gin.H{
			"code":  "roguelike_authority_required",
			"error": "журнал персонажа забега изменяется только атомарной командой боя",
		})
		return
	}

	for _, item := range req.Events {
		ts := now
		if item.Ts != nil {
			ts = *item.Ts
		}
		row := CharacterEvent{
			CharacterID:   characterID,
			ClientEventID: item.ClientEventID,
			Ts:            ts,
			Type:          item.Type,
			Payload:       item.Payload,
		}

		var create *gorm.DB
		if item.ClientEventID != nil {
			create = tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&row)
		} else {
			create = tx.Create(&row)
		}
		if create.Error != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка сохранения событий"})
			return
		}
		if item.ClientEventID != nil && create.RowsAffected == 0 {
			if err := tx.Where("character_id = ? AND client_event_id = ?", characterID, *item.ClientEventID).First(&row).Error; err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка чтения сохранённого события"})
				return
			}
		}
		rows = append(rows, row)
	}
	if err := tx.Commit().Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка завершения сохранения событий"})
		return
	}
	c.JSON(http.StatusCreated, rows)
}

// Shared by the compatibility PATCH and a character's own encounter command.
// The caller must lock and authorize the sheet and its game mode first. Item
// grants are part of the caller's transaction, including on a later failure.
func prepareLockedRuntimeUpdates(tx *gorm.DB, locked CharacterV3, req PatchCharacterRuntimeRequest, run *RoguelikeRun, admin bool) (map[string]interface{}, error) {
	if err := validateItemEquipmentChange(tx, locked, req.Equipment); err != nil {
		return nil, err
	}
	dormantPools, err := dormantCharacterItemResourcePools(tx, locked, req)
	if err != nil {
		return nil, err
	}
	updates := runtimeUpdatesForLockedCharacter(locked, req, dormantPools)
	if req.ExpectedRuntimeRevision != nil && locked.RuntimeRevision != *req.ExpectedRuntimeRevision {
		expected := *req.ExpectedRuntimeRevision
		actual := locked.RuntimeRevision
		return nil, &characterRuntimeCommandError{
			Status: http.StatusConflict, Code: "runtime_revision_conflict",
			Message: "character runtime revision is stale", CharacterID: locked.ID.String(),
			ExpectedRuntimeRevision: &expected, ActualRuntimeRevision: &actual,
		}
	}
	if run != nil {
		if err := validateRunItemPatch(locked, req); err != nil {
			return nil, err
		}
	} else if err := grantOrdinaryCharacterItems(tx, locked, req.Equipment, req.InventoryItems, admin); err != nil {
		return nil, err
	}
	return updates, nil
}

// PatchCharacterRuntime обновляет только runtime-поля (экипировка, инвентарь, ресурсы).
func (cc *CharacterV3Controller) PatchCharacterRuntime(c *gin.Context) {
	local := *cc
	local.db = cc.db.WithContext(c.Request.Context())
	cc = &local
	userID, ok := requireCharacterV3UserID(c)
	if !ok {
		return
	}

	characterID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "неверный ID персонажа"})
		return
	}

	_, allowed := cc.loadCharacterV3ForAccess(c, characterID, userID, characterV3Write)
	if !allowed {
		return
	}

	var req PatchCharacterRuntimeRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "неверные данные запроса", "details": err.Error()})
		return
	}

	var full CharacterV3
	txErr := performanceTransaction(cc.db, c.Request.Context(), func(tx *gorm.DB) error {
		var roguelikeRun *RoguelikeRun
		var locked CharacterV3
		if err := characterV3OwnerScope(tx.Clauses(clause.Locking{Strength: "UPDATE"}), c, userID).
			Where("id = ?", characterID).First(&locked).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errCharacterV3OwnerChanged
			}
			return err
		}
		var authErr error
		roguelikeRun, authErr = authorizeRoguelikeCharacterMutation(
			tx, locked, locked.UserID, c.GetHeader(roguelikeRunHeader), c.GetHeader(roguelikeIntentHeader),
		)
		if authErr != nil {
			return authErr
		}
		if roguelikeRun != nil && c.GetHeader(roguelikeIntentHeader) == roguelikeIntentCamp {
			if err := validateRoguelikeCampRuntimePatch(locked, req); err != nil {
				return err
			}
			if err := validateRoguelikeCampAttunementCards(tx, locked, req); err != nil {
				return err
			}
		}
		if roguelikeRun != nil && c.GetHeader(roguelikeIntentHeader) == roguelikeIntentCampAction {
			if req.ExpectedRuntimeRevision == nil || req.Equipment != nil || (req.MaxHP != nil && *req.MaxHP != locked.MaxHP) {
				return roguelikeMutationError("roguelike_action_patch_invalid", "действие требует актуальной версии листа и не может менять экипировку или максимум хитов", locked.ID)
			}
			patch := CharacterRuntimeCommandPatch{CurrentHP: req.CurrentHP, InventoryItems: req.InventoryItems,
				Resources: req.Resources, MaxResources: req.MaxResources, ActiveEffects: req.ActiveEffects,
				TurnState: req.TurnState, Currency: req.Currency}
			if err := validateRoguelikeCampAction(locked, patch); err != nil {
				return err
			}
			if _, err := runtimeCommandUpdates(locked, patch); err != nil {
				return err
			}
		}
		if roguelikeRun != nil && c.GetHeader(roguelikeIntentHeader) == roguelikeIntentLevel &&
			roguelikeRun.PendingLevel != locked.Level {
			return roguelikeMutationError(
				"roguelike_level_up_not_pending", "сначала завершите мастер повышения уровня", locked.ID,
			)
		}
		if changesLinkedCompanions(locked, req.TurnState) {
			return &characterRuntimeCommandError{
				Status: http.StatusConflict, Code: "encounter_summon_conflict",
				Message: "Призванные существа участвуют в общем бою. Обновите лист и повторите действие в бою.", CharacterID: locked.ID.String(),
			}
		}
		updates, err := prepareLockedRuntimeUpdates(tx, locked, req, roguelikeRun, canManageEntityTags(c))
		if err != nil {
			return err
		}
		if len(updates) > 0 {
			updates["runtime_revision"] = locked.RuntimeRevision + 1
			result := characterV3OwnerScope(tx.Model(&CharacterV3{}), c, userID).
				Where("id = ? AND runtime_revision = ?", characterID, locked.RuntimeRevision).
				Updates(updates)
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected != 1 {
				return errCharacterV3OwnerChanged
			}
		}
		if err := tx.Preload("User").Preload("Group").First(&full, locked.ID).Error; err != nil {
			return err
		}
		return nil
	})
	if errors.Is(txErr, errCharacterV3OwnerChanged) {
		c.JSON(http.StatusConflict, gin.H{"error": "владелец персонажа изменился; повторите запрос"})
		return
	}
	var runtimeConflict *characterRuntimeCommandError
	if errors.As(txErr, &runtimeConflict) {
		writeCharacterRuntimeCommandError(c, txErr)
		return
	}
	if txErr != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "ошибка обновления runtime", "details": txErr.Error()})
		return
	}
	full.AccessMode = characterV3AccessOwner
	c.JSON(http.StatusOK, full)
}
