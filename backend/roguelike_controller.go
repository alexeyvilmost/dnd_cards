package main

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"dnd-cards-backend/roguelikecontent"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	roguelikeHealingPotionCard = "CARD-0839"
	roguelikeGreaterPotionCard = "CARD-0840"
	roguelikeArrowCard         = "CARD-0728"
	roguelikeBoltCard          = "CARD-0749"
)

type RoguelikeController struct {
	db          *gorm.DB
	combatCache *combatRuntimeCache
}

func NewRoguelikeController(db *gorm.DB) *RoguelikeController {
	return &RoguelikeController{db: db, combatCache: newCombatRuntimeCache()}
}

type roguelikeHTTPError struct {
	Status  int
	Code    string
	Message string
}

func (e *roguelikeHTTPError) Error() string { return e.Message }

func roguelikeError(status int, code, message string) error {
	return &roguelikeHTTPError{Status: status, Code: code, Message: message}
}

func roguelikeCommandRequestHash(request RoguelikeCommandRequest) (string, error) {
	raw, err := json.Marshal(request)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sha256.Sum256(raw)), nil
}

func resetRoguelikeCloneRuntime(character *CharacterV3) error {
	character.CurrentHP = character.MaxHP
	resources := JSONMap{}
	if character.MaxResources != nil {
		var err error
		resources, err = mapFromJSON(*character.MaxResources)
		if err != nil {
			return fmt.Errorf("clone maximum resources: %w", err)
		}
	}
	activeEffects := ActiveEffectRows{}
	turnState := JSONMap{}
	character.Resources = &resources
	character.ActiveEffects = &activeEffects
	character.TurnState = &turnState
	character.CurrentEncounterID = nil
	character.RuntimeRevision = 0
	return nil
}

type RoguelikeOffer struct {
	ID            string `json:"id"`
	CardID        string `json:"card_id"`
	CardNumber    string `json:"card_number"`
	Name          string `json:"name"`
	Price         int    `json:"price"`
	PriceCurrency string `json:"price_currency,omitempty"`
	Quantity      int    `json:"quantity"`
	Pinned        bool   `json:"pinned"`
	Sold          bool   `json:"sold"`
	StartingOnly  bool   `json:"starting_only,omitempty"`
}

type RoguelikeShop struct {
	SettingsVersion int              `json:"settings_version,omitempty"`
	Generation      int              `json:"generation"`
	PinnedOfferID   string           `json:"pinned_offer_id,omitempty"`
	Offers          []RoguelikeOffer `json:"offers"`
	Staples         []RoguelikeOffer `json:"staples"`
}

func mapFromJSON(value any) (JSONMap, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	result := JSONMap{}
	if err = json.Unmarshal(raw, &result); err != nil {
		return nil, err
	}
	return result, nil
}

func decodeJSONMap(value JSONMap, target any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, target)
}

func numberFromJSON(value any) (int, bool) {
	switch number := value.(type) {
	case int:
		return number, true
	case int64:
		return int(number), true
	case float64:
		return int(number), number == float64(int(number))
	case json.Number:
		parsed, err := number.Int64()
		return int(parsed), err == nil
	default:
		return 0, false
	}
}

func newRoguelikeSeed() (string, error) {
	bytes := make([]byte, 32)
	if _, err := rand.Read(bytes); err != nil {
		return "", err
	}
	return hex.EncodeToString(bytes), nil
}

func ownedRoguelikeRun(tx *gorm.DB, id, userID uuid.UUID, lock bool, catalogs ...*frozenCatalogReadScope) (*RoguelikeRun, error) {
	query := tx.Where("id = ? AND user_id = ?", id, userID)
	if lock {
		query = query.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	var run RoguelikeRun
	if err := query.First(&run).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, roguelikeError(http.StatusNotFound, "run_not_found", "забег не найден")
		}
		return nil, err
	}
	if err := loadFrozenCombatCatalog(tx, &run, catalogs...); err != nil {
		return nil, err
	}
	if lock {
		if err := captureColdRunColumns(&run); err != nil {
			return nil, err
		}
	}
	if len(run.Party) > 0 {
		if err := loadRoguelikeParty(tx, &run, lock); err != nil {
			return nil, err
		}
	} else {
		// Party loading already fetches the leader with every other member.
		// Preloading it first doubles its potentially large retained snapshot.
		var character CharacterV3
		if err := tx.First(&character, "id = ?", run.CharacterID).Error; err != nil {
			if !errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, err
			}
		} else {
			character.AccessMode = characterV3AccessOwner
			run.Character = &character
		}
	}
	run.TrustedCombatAvailable = os.Getenv("RULES_WORKER_URL") != ""
	if state, ok := run.CombatEnvelope["state"].(map[string]any); ok {
		run.CombatState = JSONMap(state)
	}
	return &run, nil
}

func roguelikeRunResponse(run *RoguelikeRun) (JSONMap, error) {
	return mapFromJSON(map[string]any{"run": run})
}

func writeRoguelikeError(c *gin.Context, err error) {
	var domain *roguelikeHTTPError
	if errors.As(err, &domain) {
		writeGameplayError(c, domain.Status, domain.Code, gin.H{"error": domain.Message})
		return
	}
	writeGameplayError(c, http.StatusInternalServerError, "run_state_error", gin.H{"error": "ошибка состояния забега"})
}

func validateRoguelikeSource(tx *gorm.DB, source *CharacterV3, userID uuid.UUID) error {
	if source.UserID != userID {
		return roguelikeError(http.StatusForbidden, "source_forbidden", "персонаж принадлежит другому пользователю")
	}
	if source.CharacterType == "dungeon_crawl" {
		return roguelikeError(http.StatusBadRequest, "source_is_run_character", "нельзя начать забег с персонажа другого забега")
	}
	if source.Level != roguelikecontent.StartingLevel() || source.ClassID == nil {
		return roguelikeError(http.StatusBadRequest, "starting_level_required", "для старта нужен персонаж 1 уровня")
	}
	var class Class
	if err := tx.Select("id").Where("id = ?", *source.ClassID).First(&class).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return roguelikeError(http.StatusBadRequest, "class_not_found", "класс персонажа не найден в библиотеке")
		}
		return err
	}
	if source.ClassLevels != nil {
		if len(*source.ClassLevels) != 1 {
			return roguelikeError(http.StatusBadRequest, "single_class_required", "мультикласс для этого режима недоступен")
		}
		level, ok := numberFromJSON((*source.ClassLevels)[source.ClassID.String()])
		if !ok || level != roguelikecontent.StartingLevel() {
			return roguelikeError(http.StatusBadRequest, "starting_level_required", "для старта нужен персонаж 1 уровня")
		}
	}
	return nil
}

func addInventoryItem(character *CharacterV3, cardID string, quantity int) {
	rows := InventoryItemRows{}
	if character.InventoryItems != nil {
		rows = append(rows, (*character.InventoryItems)...)
	}
	for index := range rows {
		if rows[index].CardID == cardID && rows[index].ContainerID == "" {
			rows[index].Qty += quantity
			character.InventoryItems = &rows
			return
		}
	}
	rows = append(rows, InventoryItemRow{CardID: cardID, Qty: quantity})
	character.InventoryItems = &rows
}

func setCharacterGold(character *CharacterV3, gold int) {
	currency := cloneJSONMapValue(character.Currency)
	currency["gold"] = gold
	character.Currency = &currency
}

func characterGold(character *CharacterV3) int {
	if character.Currency == nil {
		return 0
	}
	value, _ := numberFromJSON((*character.Currency)["gold"])
	if value < 0 {
		return 0
	}
	return value
}

func roguelikeCarryingCapacity(character *CharacterV3) float64 {
	if character.RuleState != nil {
		if capacity, ok := numberFromJSON((*character.RuleState)["carryingCapacity"]); ok && capacity > 0 {
			return float64(capacity)
		}
	}
	strength := 10
	if character.Abilities != nil {
		if value, ok := numberFromJSON((*character.Abilities)["str"]); ok && value > 0 {
			strength = value
		}
	}
	size := 2
	if character.RuleState != nil {
		if value, ok := numberFromJSON((*character.RuleState)["size"]); ok && value >= 0 {
			size = value
		}
	}
	multiplier := 1.0
	if size <= 0 {
		multiplier = 0.5
	} else if size > 2 {
		multiplier = math.Pow(2, float64(size-2))
	}
	return float64(strength*15) * multiplier
}

func roguelikeInventoryWeight(tx *gorm.DB, character *CharacterV3) (float64, error) {
	owned, err := roguelikeItemOwnership(character.Equipment, character.InventoryItems)
	if err != nil {
		return 0, err
	}
	if len(owned) == 0 {
		return 0, nil
	}
	ids := make([]string, 0, len(owned))
	for id := range owned {
		ids = append(ids, id)
	}
	var cards []Card
	if err := tx.Select("id", "weight").Where("id IN ?", ids).Find(&cards).Error; err != nil {
		return 0, err
	}
	weight := 0.0
	for _, card := range cards {
		if card.Weight != nil && *card.Weight > 0 {
			weight += *card.Weight * float64(owned[card.ID.String()])
		}
	}
	return weight, nil
}

func validateRoguelikeAdditionalWeight(tx *gorm.DB, character *CharacterV3, card *Card, quantity int) error {
	if quantity < 1 {
		return roguelikeError(http.StatusConflict, "invalid_item_quantity", "количество предметов должно быть положительным")
	}
	current, err := roguelikeInventoryWeight(tx, character)
	if err != nil {
		return err
	}
	additional := 0.0
	if card.Weight != nil && *card.Weight > 0 {
		additional = *card.Weight * float64(quantity)
	}
	if current+additional > roguelikeCarryingCapacity(character)+0.000001 {
		return roguelikeError(http.StatusConflict, "carrying_capacity_exceeded", "этот предмет превышает грузоподъёмность персонажа")
	}
	return nil
}

func validateRoguelikeCurrentWeight(tx *gorm.DB, character *CharacterV3) error {
	weight, err := roguelikeInventoryWeight(tx, character)
	if err != nil {
		return err
	}
	if weight > roguelikeCarryingCapacity(character)+0.000001 {
		return roguelikeError(http.StatusConflict, "carrying_capacity_exceeded", "инвентарь персонажа превышает его грузоподъёмность")
	}
	return nil
}

func roguelikeCardByNumber(tx *gorm.DB, cardNumber string) (*Card, error) {
	var card Card
	if err := tx.Where("card_number = ?", cardNumber).First(&card).Error; err != nil {
		return nil, fmt.Errorf("load roguelike card %s: %w", cardNumber, err)
	}
	return &card, nil
}

func roguelikeStaples(tx *gorm.DB, cfg MerchantConfig, starting bool) ([]RoguelikeOffer, error) {
	result := []RoguelikeOffer{{ID: "staple:supplies", Name: "Комплект лагерных припасов", Price: cfg.SuppliesPrice, Quantity: 1}}
	tags := []string{cfg.StapleTag}
	if starting {
		tags = append(tags, cfg.StartingTag)
	}
	seen := map[string]bool{}
	for _, tag := range tags {
		items, err := taggedMerchantItems(tx, tag)
		if err != nil {
			return nil, err
		}
		for _, item := range items {
			card, rule := item.Card, item.Rule
			if seen[card.ID.String()] {
				continue
			}
			seen[card.ID.String()] = true
			price, err := runCardPrice(card, rule)
			if err != nil {
				return nil, err
			}
			name := card.Name
			if rule.Quantity > 1 {
				name = fmt.Sprintf("%s ×%d", name, rule.Quantity)
			}
			result = append(result, RoguelikeOffer{ID: "staple:" + card.ID.String(), CardID: card.ID.String(), CardNumber: card.CardNumber, Name: name, Price: price, PriceCurrency: "copper", Quantity: rule.Quantity, StartingOnly: tag != cfg.StapleTag})
		}
	}
	return result, nil
}

func generateRoguelikeShop(tx *gorm.DB, run *RoguelikeRun, level int, preserve *RoguelikeOffer) (JSONMap, error) {
	cfg, version, err := loadMerchantConfig(tx)
	if err != nil {
		return nil, err
	}
	entries, cardByNumber, err := runPoolEntries(tx, cfg.PoolTag)
	if err != nil {
		return nil, err
	}
	staples, err := roguelikeStaples(tx, cfg, run.EncountersWon == 0)
	if err != nil {
		return nil, err
	}
	unlimited := map[string]bool{}
	for _, s := range staples {
		unlimited[s.CardNumber] = true
	}
	available := []roguelikeShopManifestEntry{}
	rarities := map[string]string{}
	for number, card := range cardByNumber {
		rarities[number] = string(card.Rarity)
	}
	for _, entry := range entries {
		if entry.MinLevel <= level && !unlimited[entry.CardNumber] {
			available = append(available, entry)
		}
	}
	current := RoguelikeShop{}
	_ = decodeJSONMap(run.Shop, &current)
	generation := current.Generation + 1
	shop := RoguelikeShop{Generation: generation, SettingsVersion: version}
	offers := []RoguelikeOffer{}
	pinned := ""
	if preserve != nil && !preserve.Sold {
		copy := *preserve
		copy.Pinned = true
		offers = append(offers, copy)
		shop.PinnedOfferID = copy.ID
		pinned = copy.CardNumber
	}
	stockPolicy := cfg.level(level)
	if run.Mode == urvinMode {
		definition, modeErr := urvinRules(run)
		if modeErr != nil {
			return nil, modeErr
		}
		stockPolicy.Slots *= definition.Shop.OfferMultiplier
		stockPolicy.MagicLimit += definition.Shop.ExtraMagicSlots
	}
	selected, err := selectConfiguredMerchantStock(run.RunSeed, generation, run.EncountersWon, level, available, rarities, pinned, stockPolicy)
	if err != nil {
		return nil, err
	}
	if run.Mode == urvinMode {
		selected, err = urvinFeaturedStock(run, generation, level, available, rarities, selected, pinned)
		if err != nil {
			return nil, err
		}
	}
	for _, entry := range selected {
		card := cardByNumber[entry.CardNumber]
		rule, err := runCardRule(tx, card)
		if err != nil {
			return nil, err
		}
		offerID := uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprintf("%s:shop:%d:%s", run.ID, generation, entry.CardNumber)))
		offers = append(offers, RoguelikeOffer{ID: offerID.String(), CardID: card.ID.String(), CardNumber: card.CardNumber, Name: card.Name, Price: entry.Price, PriceCurrency: "copper", Quantity: rule.Quantity})
	}
	shop.Offers = offers
	shop.Staples = staples
	return mapFromJSON(shop)
}

func roguelikeCheckpoint(run *RoguelikeRun, character *CharacterV3) (JSONMap, error) {
	characterCopy := *character
	characterCopy.User = User{}
	characterCopy.Group = nil
	characterCopy.AccessMode = ""
	characterMap, err := mapFromJSON(characterCopy)
	if err != nil {
		return nil, err
	}
	return mapFromJSON(map[string]any{
		"experience": run.Experience, "gold": run.Gold, "supplies": run.Supplies,
		"encounters_won": run.EncountersWon, "game_clock_hours": run.GameClockHours, "game_clock_remainder_seconds": run.GameClockRemainderSeconds, "last_long_rest_remainder_seconds": run.LastLongRestRemainderSeconds,
		"last_long_rest_hour": run.LastLongRestHour, "paid_refresh_count": run.PaidRefreshCount,
		"pending_level":     run.PendingLevel,
		"encounter_history": roguelikeEncounterHistory(run.Checkpoint),
		"shop":              run.Shop, "character": characterMap, "characters": run.Characters,
		"journey": run.Journey, "journey_private": run.JourneyPrivate,
	})
}

func advanceRoguelikeClock(run *RoguelikeRun, seconds int) {
	total := run.GameClockRemainderSeconds + seconds
	run.GameClockHours += total / 3600
	run.GameClockRemainderSeconds = total % 3600
}

func roguelikeRestElapsedSeconds(run *RoguelikeRun, commandType string) int {
	switch commandType {
	case "short_rest", "bind_weapon":
		return 3600
	case "long_rest":
		since := (run.GameClockHours-run.LastLongRestHour)*3600 + run.GameClockRemainderSeconds - run.LastLongRestRemainderSeconds
		wait := 16*3600 - since
		if wait < 0 {
			wait = 0
		}
		return wait + 8*3600
	default:
		return 0
	}
}

func saveRoguelikeRun(tx *gorm.DB, run *RoguelikeRun) error {
	run.UpdatedAt = tx.NowFunc().UTC().Truncate(time.Microsecond)
	columns := map[string]any{
		"status": run.Status, "phase": run.Phase, "revision": run.Revision,
		"experience": run.Experience, "gold": run.Gold, "supplies": run.Supplies,
		"encounters_won": run.EncountersWon, "attempt": run.Attempt,
		"game_clock_hours": run.GameClockHours, "game_clock_remainder_seconds": run.GameClockRemainderSeconds, "last_long_rest_remainder_seconds": run.LastLongRestRemainderSeconds, "last_long_rest_hour": run.LastLongRestHour,
		"paid_refresh_count": run.PaidRefreshCount, "pending_level": run.PendingLevel,
		"encounter": run.Encounter, "combat_envelope": nonNilRoguelikeMap(run.CombatEnvelope), "combat_catalog": nonNilRoguelikeMap(run.CombatCatalog),
		"shop": run.Shop, "checkpoint": run.Checkpoint, "last_reward": run.LastReward,
		"mode": run.Mode, "journey": nonNilRoguelikeMap(run.Journey), "mode_rules": nonNilRoguelikeMap(run.ModeRules), "journey_private": nonNilRoguelikeMap(run.JourneyPrivate),
		"updated_at": run.UpdatedAt,
	}
	if err := prepareRunStorageColumns(tx, run, columns); err != nil {
		return err
	}
	return tx.Model(&RoguelikeRun{}).Where("id = ?", run.ID).Updates(columns).Error
}

func (rc *RoguelikeController) Create(c *gin.Context) {
	userID, ok := requireCharacterV3UserID(c)
	if !ok {
		return
	}
	var request CreateRoguelikeRunRequest
	if err := c.ShouldBindJSON(&request); err != nil || (request.SourceCharacterID == uuid.Nil && len(request.SourceCharacterIDs) == 0 && len(request.Templates) == 0 && request.ChallengeCode == "") {
		writeGameplayError(c, http.StatusBadRequest, "source_required", gin.H{"error": "выберите персонажа для забега"})
		return
	}
	var created *RoguelikeRun
	var options []*sql.TxOptions
	if request.Challenge || request.ChallengeCode != "" {
		options = append(options, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
	}
	err := rc.db.Transaction(func(tx *gorm.DB) error {
		if err := prepareUrvinRequest(tx, &request); err != nil {
			return err
		}
		if len(request.Templates) > 0 {
			ids := request.SourceCharacterIDs
			if request.SourceCharacterID != uuid.Nil {
				if len(ids) > 0 {
					return roguelikeError(400, "ambiguous_party", "Передайте один способ выбора персонажей")
				}
				ids = []uuid.UUID{request.SourceCharacterID}
			}
			var err error
			created, err = createRoguelikePartyFromSelection(tx, userID, ids, request.Templates, request.ChallengeCode)
			if err == nil {
				err = configureRoguelikeMode(tx, created, request)
			}
			return err
		}
		if len(request.SourceCharacterIDs) > 0 {
			if request.SourceCharacterID != uuid.Nil {
				return roguelikeError(400, "ambiguous_party", "Передайте один способ выбора персонажей")
			}
			var err error
			created, err = createRoguelikeParty(tx, userID, request.SourceCharacterIDs)
			if err == nil {
				err = configureRoguelikeMode(tx, created, request)
			}
			return err
		}
		var source CharacterV3
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&source, "id = ?", request.SourceCharacterID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return roguelikeError(http.StatusNotFound, "source_not_found", "персонаж не найден")
			}
			return err
		}
		if err := validateRoguelikeSource(tx, &source, userID); err != nil {
			return err
		}
		seed, err := newRoguelikeSeed()
		if err != nil {
			return err
		}
		clone := source
		clone.ID = uuid.New()
		clone.GroupID = nil
		clone.Group = nil
		clone.User = User{}
		clone.Name = strings.TrimSpace(source.Name)
		clone.CharacterType = "dungeon_crawl"
		if err = resetRoguelikeCloneRuntime(&clone); err != nil {
			return err
		}
		clone.CreatedAt = time.Time{}
		clone.UpdatedAt = time.Time{}
		potion, err := roguelikeCardByNumber(tx, roguelikeHealingPotionCard)
		if err != nil {
			return err
		}
		addInventoryItem(&clone, potion.ID.String(), 1)
		if err = validateRoguelikeCurrentWeight(tx, &clone); err != nil {
			return err
		}
		if err = tx.Omit("User", "Group").Create(&clone).Error; err != nil {
			return err
		}
		run := &RoguelikeRun{
			ID: uuid.New(), UserID: userID, SourceCharacterID: source.ID, CharacterID: clone.ID,
			Status: RoguelikeStatusActive, Phase: RoguelikePhaseCamp, Supplies: 1,
			Gold: characterGold(&source), Attempt: 1, LastLongRestHour: -24, RunSeed: seed,
			Encounter: JSONMap{}, Shop: JSONMap{}, Checkpoint: JSONMap{}, LastReward: JSONMap{},
		}
		setCharacterGold(&clone, run.Gold)
		if err = tx.Model(&CharacterV3{}).Where("id = ?", clone.ID).Update("currency", clone.Currency).Error; err != nil {
			return err
		}
		run.Shop, err = generateRoguelikeShop(tx, run, 1, nil)
		if err != nil {
			return err
		}
		run.Checkpoint, err = roguelikeCheckpoint(run, &clone)
		if err != nil {
			return err
		}
		if err = tx.Omit("Character").Create(run).Error; err != nil {
			return err
		}
		run.Character = &clone
		run.Character.AccessMode = characterV3AccessOwner
		created = run
		return configureRoguelikeMode(tx, run, request)
	}, options...)
	if err != nil {
		writeRoguelikeError(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"run": created})
}

func (rc *RoguelikeController) List(c *gin.Context) {
	userID, ok := requireCharacterV3UserID(c)
	if !ok {
		return
	}
	var runs []RoguelikeRun
	if err := rc.db.Preload("Character").Where("user_id = ?", userID).Order("updated_at DESC").Find(&runs).Error; err != nil {
		writeRoguelikeError(c, err)
		return
	}
	for index := range runs {
		if len(runs[index].Party) > 0 {
			if err := loadRoguelikeParty(rc.db, &runs[index], false); err != nil {
				writeRoguelikeError(c, err)
				return
			}
		}
		if runs[index].Character != nil {
			runs[index].Character.AccessMode = characterV3AccessOwner
		}
	}
	// Kept for older clients; source sheets are reusable run templates and are never occupied.
	c.JSON(http.StatusOK, gin.H{"runs": runs, "unavailable_source_character_ids": []string{}})
}

func (rc *RoguelikeController) Get(c *gin.Context) {
	userID, ok := requireCharacterV3UserID(c)
	if !ok {
		return
	}
	runID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		writeGameplayError(c, http.StatusBadRequest, "invalid_run_id", gin.H{"error": "неверный ID забега"})
		return
	}
	if combatAsyncEnabled() && rc.combatCache != nil {
		if run := rc.combatCache.pendingFrame(runID, userID); run != nil {
			rc.writeCombatReadResponse(c, run)
			return
		}
		rc.combatCache.acknowledgeReload(runID, userID)
	}
	run, err := ownedRoguelikeRun(rc.db, runID, userID, false)
	if err != nil {
		writeRoguelikeError(c, err)
		return
	}
	rc.writeCombatReadResponse(c, run)
}

func roguelikeEncounterCandidates(level, budget, encountersWon int, available map[string]Monster) []struct {
	Entry    roguelikeMonsterEntry
	Monster  Monster
	Quantity int
} {
	result := []struct {
		Entry    roguelikeMonsterEntry
		Monster  Monster
		Quantity int
	}{}
	for _, entry := range roguelikeMonsterPool {
		monster, exists := available[entry.Slug]
		if !exists || entry.MinLevel > level || entry.GeneratorWeight <= 0 {
			continue
		}
		quantity := (budget + entry.XP/2) / entry.XP
		if quantity < 1 {
			quantity = 1
		}
		if quantity > entry.MaxCount {
			quantity = entry.MaxCount
		}
		// Three Toughs combine sustained ranged pressure with Pack Tactics.
		// The L3 melee-fighter diagnostic fell from 93/100 wins against two to
		// 50/100 against three. This is a solo generator limit, not a stat-block
		// change or an XP multiplier; higher-level compositions remain separate.
		if entry.Slug == "tough" && level <= 3 && quantity > 2 {
			quantity = 2
		}
		// L1 greatsword diagnostic: 97/100 wins against one Zombie versus
		// 61/100 against two. Keep Undead Fortitude and XP unchanged; delay
		// the second body until the hero has level-two HP and Action Surge.
		// Goblin L1 diagnostic: 91/100 against one versus 61/100 against two.
		if (entry.Slug == "zombie" || entry.Slug == "goblin-warrior") && level == 1 && quantity > 1 {
			quantity = 1
		}
		bodyLimit := 3
		if level <= 2 {
			bodyLimit = 2
		}
		if level == 1 && encountersWon < 2 {
			bodyLimit = 1
		}
		if quantity > bodyLimit {
			quantity = bodyLimit
		}
		total := quantity * entry.XP
		if total*2 < budget || total > budget+budget/2 {
			continue
		}
		result = append(result, struct {
			Entry    roguelikeMonsterEntry
			Monster  Monster
			Quantity int
		}{entry, monster, quantity})
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Entry.Slug < result[j].Entry.Slug })
	return result
}

func startRoguelikeEncounter(tx *gorm.DB, run *RoguelikeRun) error {
	if run.Status != RoguelikeStatusActive || run.Phase != RoguelikePhaseCamp {
		return roguelikeError(http.StatusConflict, "camp_required", "новую встречу можно начать только из лагеря")
	}
	if run.PendingLevel != 0 {
		return roguelikeError(http.StatusConflict, "level_up_pending", "сначала подтвердите начатое повышение уровня")
	}
	level := roguelikeLevelForXP(run.Experience)
	if run.Experience >= roguelikeVictoryXP {
		return roguelikeError(http.StatusConflict, "victory_ready", "цель забега достигнута — завершите его кнопкой «Победа!»")
	}
	if run.Character == nil || run.Character.Level != level {
		return roguelikeError(http.StatusConflict, "level_up_required", "сначала повысьте уровень персонажа")
	}
	for _, member := range roguelikeCharacters(run) {
		if member.Level != level {
			return roguelikeError(409, "party_level_required", "Сначала повысьте уровень всех участников группы")
		}
	}
	// An attempt reuses the encounter that was already drawn. Catalog edits,
	// equipment changes and a deployment must not reroll a failed encounter.
	if number, ok := numberFromJSON(run.Encounter["number"]); ok && number == run.EncountersWon+1 {
		run.LastReward = JSONMap{}
		run.Phase = RoguelikePhaseCombat
		if os.Getenv("RULES_WORKER_URL") != "" {
			run.Encounter["trusted_required"] = true
		}
		return nil
	}
	difficulty, budget := roguelikeEncounterBudget(level, run.Experience)
	slugs := make([]string, 0, len(roguelikeMonsterPool))
	for _, entry := range roguelikeMonsterPool {
		if entry.GeneratorWeight > 0 {
			slugs = append(slugs, entry.Slug)
		}
	}
	var monsters []Monster
	if err := tx.Where("slug IN ?", slugs).Find(&monsters).Error; err != nil {
		return err
	}
	available := map[string]Monster{}
	for _, monster := range monsters {
		available[monster.Slug] = monster
	}
	candidates := avoidRepeatedRoguelikeComposition(roguelikeEncounterCompositions(level, budget, run.EncountersWon, available), roguelikeEncounterHistory(run.Checkpoint))
	if len(candidates) == 0 {
		return roguelikeError(http.StatusConflict, "encounter_pool_unavailable", "для этого этапа нет проверенного состава встречи")
	}
	index := roguelikeDeterministicInt(run.RunSeed, "encounter", run.EncountersWon+1, len(candidates))
	selected := candidates[index]
	partySize := roguelikePartySize(run)
	selectedMonsters := []Monster{}
	roster := []map[string]any{}
	names := []string{}
	for _, member := range selected.Members {
		member.Quantity *= partySize
		if run.Mode == urvinMode {
			difficulty, _ := run.Journey["difficulty"].(string)
			member.Monster.MaxHP = urvinMonsterHP(member.Monster.MaxHP, difficulty)
		}
		selectedMonsters = append(selectedMonsters, member.Monster)
		roster = append(roster, map[string]any{"monster_id": member.Monster.ID,
			"monster_slug": member.Entry.Slug, "monster_name": member.Monster.Name,
			"quantity": member.Quantity, "xp_each": member.Entry.XP})
		names = append(names, fmt.Sprintf("%s ×%d", member.Monster.Name, member.Quantity))
	}
	catalog, err := freezeRoguelikeMonsterCatalog(tx, selectedMonsters)
	if err != nil {
		return err
	}
	encounter, err := mapFromJSON(map[string]any{
		"number": run.EncountersWon + 1, "difficulty": difficulty, "budget_xp": budget * partySize,
		"monster_name": strings.Join(names, ", "), "quantity": selected.Quantity * partySize,
		"roster": roster, "composition_key": selected.Key, "xp_total": selected.XP * partySize, "party_size": partySize,
		"generator_version": "roguelike-encounters-v3", "catalog": catalog,
		"map_index":             roguelikeDeterministicInt(run.RunSeed, "battle-map-v2", run.EncountersWon+1, 8),
		"map_seed":              roguelikeDeterministicInt(run.RunSeed, "battle-map-layout-v1", run.EncountersWon+1, 1<<30),
		"map_generator_version": "scatter-v1",
	})
	if err != nil {
		return err
	}
	run.CombatEnvelope = JSONMap{}
	run.CombatCatalog = JSONMap{}
	run.Encounter = encounter
	if os.Getenv("RULES_WORKER_URL") != "" {
		run.Encounter["trusted_required"] = true
	}
	run.LastReward = JSONMap{}
	run.Phase = RoguelikePhaseCombat
	return nil
}

func combatOutcome(character *CharacterV3) string {
	if character == nil || character.TurnState == nil {
		return ""
	}
	raw, exists := (*character.TurnState)[SOLO_COMBAT_KEY]
	if !exists {
		return ""
	}
	combat, ok := raw.(map[string]any)
	if !ok {
		if typed, typedOK := raw.(JSONMap); typedOK {
			combat = typed
		} else {
			return ""
		}
	}
	outcome, _ := combat["outcome"].(string)
	return outcome
}

const SOLO_COMBAT_KEY = "solo_combat_v1"

func clearCharacterSoloCombat(character *CharacterV3) {
	turnState := cloneJSONMapValue(character.TurnState)
	delete(turnState, SOLO_COMBAT_KEY)
	character.TurnState = &turnState
	character.RuntimeRevision++
}

func encounterNumber(run *RoguelikeRun, key string) (int, error) {
	value, ok := numberFromJSON(run.Encounter[key])
	if !ok {
		return 0, fmt.Errorf("bad encounter %s", key)
	}
	return value, nil
}

func grantRoguelikeLootByKind(
	tx *gorm.DB,
	run *RoguelikeRun,
	character *CharacterV3,
	level int,
	kind string,
	stream string,
	cursor int,
	excluded map[string]bool,
) (*Card, error) {
	cfg, _, err := loadMerchantConfig(tx)
	if err != nil {
		return nil, err
	}
	entries, _, err := runPoolEntries(tx, cfg.PoolTag)
	if err != nil {
		return nil, err
	}
	eligible := []roguelikeShopManifestEntry{}
	for _, entry := range entries {
		if entry.MinLevel <= level && entry.Kind == kind && !excluded[entry.CardNumber] {
			eligible = append(eligible, entry)
		}
	}
	ordered := roguelikeWeightedOrder(run.RunSeed, stream, cursor, eligible)
	for _, entry := range ordered {
		card, err := roguelikeCardByNumber(tx, entry.CardNumber)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if err = validateRoguelikeAdditionalWeight(tx, character, card, 1); err != nil {
			var problem *roguelikeHTTPError
			if errors.As(err, &problem) && problem.Code == "carrying_capacity_exceeded" {
				continue
			}
			return nil, err
		}
		addInventoryItem(character, card.ID.String(), 1)
		excluded[entry.CardNumber] = true
		return card, nil
	}
	return nil, nil
}

func appendRoguelikeLoot(
	tx *gorm.DB,
	run *RoguelikeRun,
	character *CharacterV3,
	encounterNo int,
	guaranteeMilestoneItem bool,
) ([]*Card, error) {
	level := roguelikeLevelForXP(run.Experience)
	items := []*Card{}
	excluded := map[string]bool{}
	if roguelikeDeterministicInt(run.RunSeed, "loot-chance", encounterNo, 100) < 25 {
		kind := roguelikeLootKind(level, roguelikeDeterministicInt(run.RunSeed, "loot-kind", encounterNo, 100))
		card, err := grantRoguelikeLootByKind(tx, run, character, level, kind, "loot-item", encounterNo, excluded)
		if err != nil {
			return nil, err
		}
		if card != nil {
			items = append(items, card)
		}
	}
	if guaranteeMilestoneItem {
		card, err := grantRoguelikeLootByKind(tx, run, character, level, "magic", "hoard-item", 900, excluded)
		if err != nil {
			return nil, err
		}
		if card != nil {
			items = append(items, card)
		}
	}
	return items, nil
}

func rewardRoguelikeVictory(tx *gorm.DB, run *RoguelikeRun) error {
	if run.Mode == urvinMode {
		return rewardUrvinVictory(tx, run)
	}
	encounterNo, err := encounterNumber(run, "number")
	if err != nil {
		return err
	}
	xp, err := encounterNumber(run, "xp_total")
	if err != nil {
		return err
	}
	xp /= roguelikePartySize(run)
	quantity, err := encounterNumber(run, "quantity")
	if err != nil {
		return err
	}
	previousXP := run.Experience
	gold := 0
	for enemy := 0; enemy < quantity; enemy++ {
		for die := 0; die < 3; die++ {
			gold += 1 + roguelikeDeterministicInt(run.RunSeed, "gold", encounterNo*100+enemy*3+die, 6)
		}
	}
	run.Experience += xp
	for _, milestone := range []int{900, 6500} {
		if previousXP < milestone && run.Experience >= milestone {
			hoardDice := 0
			for die := 0; die < 2; die++ {
				hoardDice += 1 + roguelikeDeterministicInt(
					run.RunSeed, "hoard", milestone*10+die, 4,
				)
			}
			gold += hoardDice * 100
		}
	}
	run.Gold += gold
	run.EncountersWon++
	run.GameClockHours++
	setCharacterGold(run.Character, run.Gold)
	loot, err := appendRoguelikeLoot(tx, run, run.Character, encounterNo, previousXP < 900 && run.Experience >= 900)
	if err != nil {
		return err
	}
	for _, member := range roguelikeCharacters(run) {
		clearCharacterSoloCombat(member)
	}
	shop, shopErr := currentShop(run)
	if shopErr != nil {
		return shopErr
	}
	var pinned *RoguelikeOffer
	for index := range shop.Offers {
		if shop.Offers[index].ID == shop.PinnedOfferID && !shop.Offers[index].Sold {
			copy := shop.Offers[index]
			pinned = &copy
			break
		}
	}
	run.Shop, err = generateRoguelikeShop(tx, run, roguelikeLevelForXP(run.Experience), pinned)
	if err != nil {
		return err
	}
	reward := map[string]any{"experience": xp, "gold": gold, "total_experience": run.Experience}
	if len(loot) > 0 {
		items := make([]map[string]any, 0, len(loot))
		for _, card := range loot {
			items = append(items, map[string]any{"card_id": card.ID, "card_number": card.CardNumber, "name": card.Name})
		}
		reward["item"] = items[0]
		reward["items"] = items
	}
	run.LastReward, err = mapFromJSON(reward)
	if err != nil {
		return err
	}
	publishRoguelikeStats(run)
	history := roguelikeEncounterHistory(run.Checkpoint)
	if key, ok := run.Encounter["composition_key"].(string); ok {
		history = append(history, key)
	}
	if len(history) > 5 {
		history = history[len(history)-5:]
	}
	run.Encounter = JSONMap{}
	run.Phase = RoguelikePhaseCamp
	run.Status = RoguelikeStatusActive
	run.Checkpoint, err = roguelikeCheckpoint(run, run.Character)
	if err == nil {
		run.Checkpoint["encounter_history"] = history
	}
	return err
}

func completeRoguelikeEncounter(tx *gorm.DB, run *RoguelikeRun) error {
	if run.Status != RoguelikeStatusActive || run.Phase != RoguelikePhaseCombat {
		return roguelikeError(http.StatusConflict, "combat_required", "активная встреча не найдена")
	}
	if run.Encounter["trusted_required"] == true && len(run.CombatEnvelope) == 0 {
		return roguelikeError(http.StatusConflict, "trusted_combat_missing", "серверный бой ещё не инициализирован")
	}
	outcome := combatOutcome(run.Character)
	var state map[string]any
	if len(run.CombatEnvelope) > 0 {
		state, _ = combatWireMap(run.CombatEnvelope["state"])
		outcome, _ = state["outcome"].(string)
	} else if run.Character != nil && run.Character.TurnState != nil {
		state, _ = combatWireMap((*run.Character.TurnState)[SOLO_COMBAT_KEY])
	}
	if roguelikeDecisionPending(state) {
		return roguelikeError(409, "combat_decision_pending", "Сначала завершите все решения и броски в бою")
	}
	switch outcome {
	case "victory":
		return rewardRoguelikeVictory(tx, run)
	case "defeat":
		publishRoguelikeStats(run)
		run.Status = RoguelikeStatusDefeat
		run.Phase = RoguelikePhaseEnded
		return nil
	default:
		return roguelikeError(http.StatusConflict, "combat_not_finished", "бой ещё не завершён или его результат не сохранён")
	}
}

func currentShop(run *RoguelikeRun) (RoguelikeShop, error) {
	var shop RoguelikeShop
	if err := decodeJSONMap(run.Shop, &shop); err != nil {
		return shop, err
	}
	return shop, nil
}

func roguelikePayloadString(request RoguelikeCommandRequest, key string) string {
	value, _ := request.Payload[key].(string)
	return strings.TrimSpace(value)
}

func pinRoguelikeOffer(run *RoguelikeRun, offerID string) error {
	shop, err := currentShop(run)
	if err != nil {
		return err
	}
	if offerID == "" {
		for index := range shop.Offers {
			shop.Offers[index].Pinned = false
		}
		shop.PinnedOfferID = ""
		run.Shop, err = mapFromJSON(shop)
		return err
	}
	for index := range shop.Offers {
		if shop.Offers[index].ID == offerID && !shop.Offers[index].Sold {
			if shop.PinnedOfferID != offerID {
				if runWalletCopper(run) < 500 {
					return roguelikeError(http.StatusConflict, "insufficient_gold", "нужно 5 зм для фиксации товара")
				}
				if err := spendRunCopper(run, 500); err != nil {
					return err
				}
				setCharacterGold(run.Character, run.Gold)
			}
			for other := range shop.Offers {
				shop.Offers[other].Pinned = other == index
			}
			shop.PinnedOfferID = offerID
			run.Shop, err = mapFromJSON(shop)
			return err
		}
	}
	return roguelikeError(http.StatusNotFound, "offer_not_found", "товар для фиксации не найден")
}

func buyRoguelikeOffer(tx *gorm.DB, run *RoguelikeRun, offerID string) error {
	return buyRoguelikeCart(tx, run, []RoguelikeCartLine{{OfferID: offerID, Quantity: 1}})
}

func buyRoguelikeQuantity(tx *gorm.DB, run *RoguelikeRun, offerID string, quantity int) error {
	shop, err := currentShop(run)
	if err != nil {
		return err
	}
	var offer *RoguelikeOffer
	isStaple := strings.HasPrefix(offerID, "staple:")
	rows := &shop.Offers
	if isStaple {
		rows = &shop.Staples
	}
	for index := range *rows {
		if (*rows)[index].ID == offerID {
			offer = &(*rows)[index]
			break
		}
	}
	if offer == nil {
		return roguelikeError(http.StatusNotFound, "offer_not_found", "товар не найден")
	}
	if offer.Sold {
		return roguelikeError(http.StatusConflict, "offer_sold", "товар уже куплен")
	}
	if !isStaple && quantity != 1 {
		return roguelikeError(409, "stock_limit", "товар доступен только в одном экземпляре предложения")
	}
	if offer.Quantity < 1 || offer.Quantity > 1000 {
		return fmt.Errorf("некорректная пачка товара")
	}
	cost, err := offerCopper(*offer)
	if err != nil {
		return err
	}
	cost, err = catalogPurchaseCopper(tx, run.Character, cost)
	if err != nil {
		return err
	}
	if err = spendRunCopper(run, cost*quantity); err != nil {
		return err
	}
	if offer.ID != "staple:supplies" {
		var card Card
		if err := tx.Where("id = ?", offer.CardID).First(&card).Error; err != nil {
			return err
		}
		if err := validateRoguelikeAdditionalWeight(tx, run.Character, &card, offer.Quantity*quantity); err != nil {
			return err
		}
	}
	if offer.ID == "staple:supplies" {
		run.Supplies += offer.Quantity * quantity
	} else {
		addInventoryItem(run.Character, offer.CardID, offer.Quantity*quantity)
	}
	if !isStaple {
		offer.Sold = true
		offer.Pinned = false
		if shop.PinnedOfferID == offer.ID {
			shop.PinnedOfferID = ""
		}
	}
	setCharacterGold(run.Character, run.Gold)
	run.Shop, err = mapFromJSON(shop)
	return err
}

func refreshRoguelikeShop(tx *gorm.DB, run *RoguelikeRun) error {
	shop, err := currentShop(run)
	if err != nil {
		return err
	}
	cfg, _, err := loadMerchantConfig(tx)
	if err != nil {
		return err
	}
	cost := cfg.RefreshPrice * (run.PaidRefreshCount + 1)
	if runWalletCopper(run) < cost*100 {
		return roguelikeError(http.StatusConflict, "insufficient_gold", fmt.Sprintf("для обновления нужно %d зм", cost))
	}
	var pinned *RoguelikeOffer
	for index := range shop.Offers {
		if shop.Offers[index].ID == shop.PinnedOfferID && !shop.Offers[index].Sold {
			copy := shop.Offers[index]
			pinned = &copy
			break
		}
	}
	if err := spendRunCopper(run, cost*100); err != nil {
		return err
	}
	run.PaidRefreshCount++
	setCharacterGold(run.Character, run.Gold)
	run.Shop, err = generateRoguelikeShop(tx, run, roguelikeLevelForXP(run.Experience), pinned)
	return err
}

type roguelikeRuntimePatch struct {
	CurrentHP     *int              `json:"current_hp"`
	Resources     *JSONMap          `json:"resources"`
	MaxResources  *JSONMap          `json:"max_resources"`
	ActiveEffects *ActiveEffectRows `json:"active_effects"`
	TurnState     *JSONMap          `json:"turn_state"`
}

// The sheet owns its Hit Die type. The trusted rest result may spend dice of
// only one type per command because hit_die_rolls has no per-roll die labels.
func roguelikeSpentHitDice(current, next, maximum *JSONMap) (spent, sides int, valid bool) {
	if current == nil || next == nil || maximum == nil {
		return 0, 0, false
	}
	found := false
	for key := range *maximum {
		if !strings.HasPrefix(key, "hit_dice_d") {
			continue
		}
		found = true
		dieSides, err := strconv.Atoi(strings.TrimPrefix(key, "hit_dice_d"))
		oldDice, oldOK := numberFromJSON((*current)[key])
		newDice, newOK := numberFromJSON((*next)[key])
		if err != nil || dieSides < 2 || dieSides > 1000 || !oldOK || !newOK || newDice > oldDice {
			return 0, 0, false
		}
		if oldDice > newDice {
			if spent > 0 {
				return 0, 0, false
			}
			spent = oldDice - newDice
			sides = dieSides
		}
	}
	return spent, sides, found
}

func resourceMapWithinMaximum(current, maximum *JSONMap) bool {
	if current == nil || maximum == nil {
		return current == nil && maximum == nil
	}
	for key, rawMaximum := range *maximum {
		rawCurrent, exists := (*current)[key]
		value, ok := numberFromJSON(rawCurrent)
		maxValue, maxOK := numberFromJSON(rawMaximum)
		if !exists || !ok || !maxOK || value < 0 || value > maxValue {
			return false
		}
	}
	for key, rawCurrent := range *current {
		if _, exists := (*maximum)[key]; exists {
			continue
		}
		value, ok := numberFromJSON(rawCurrent)
		// The rules engine materializes temporary action-economy pools in the
		// runtime snapshot even though they do not have persistent maxima.
		// They are safe to persist at rest only while empty.
		if !ok || value != 0 {
			return false
		}
	}
	return true
}

func applyRoguelikeRuntimePatch(run *RoguelikeRun, patch roguelikeRuntimePatch, long bool, hitDieRolls []int) error {
	if patch.CurrentHP == nil || *patch.CurrentHP < 0 || *patch.CurrentHP > run.Character.MaxHP {
		return roguelikeError(http.StatusBadRequest, "invalid_runtime", "отдых вернул недопустимое количество хитов")
	}
	if patch.MaxResources != nil {
		return roguelikeError(http.StatusBadRequest, "invalid_runtime", "отдых не может менять максимумы ресурсов")
	}
	if !resourceMapWithinMaximum(patch.Resources, run.Character.MaxResources) {
		return roguelikeError(http.StatusBadRequest, "invalid_runtime", "отдых вернул недопустимый запас ресурсов")
	}
	if long && *patch.CurrentHP != run.Character.MaxHP {
		return roguelikeError(http.StatusBadRequest, "invalid_long_rest", "долгий отдых должен полностью восстановить хиты")
	}
	if !long {
		if run.Character.CurrentHP < 1 {
			return roguelikeError(http.StatusConflict, "short_rest_at_zero_hp", "короткий отдых нельзя начать при 0 хитов")
		}
		if *patch.CurrentHP < run.Character.CurrentHP {
			return roguelikeError(http.StatusBadRequest, "invalid_short_rest", "короткий отдых не может уменьшить хиты")
		}
		if run.Character.Resources == nil || run.Character.MaxResources == nil || patch.Resources == nil {
			return roguelikeError(http.StatusBadRequest, "invalid_hit_dice", "в листе отсутствует ресурс костей хитов")
		}
		spentDice, dieSides, validDice := roguelikeSpentHitDice(run.Character.Resources, patch.Resources, run.Character.MaxResources)
		if !validDice || spentDice != len(hitDieRolls) {
			return roguelikeError(http.StatusBadRequest, "invalid_hit_dice", "расход костей хитов не совпадает с бросками")
		}
		conScore := 10
		if run.Character.Abilities != nil {
			if value, ok := numberFromJSON((*run.Character.Abilities)["con"]); ok {
				conScore = value
			}
		}
		maximumHealing := 0
		for _, roll := range hitDieRolls {
			if roll < 1 || roll > dieSides {
				return roguelikeError(http.StatusBadRequest, "invalid_hit_die_roll", fmt.Sprintf("результат кости хитов должен быть от 1 до %d", dieSides))
			}
			healing := roll + int(math.Floor(float64(conScore-10)/2))
			if healing < 1 {
				healing = 1
			}
			maximumHealing += healing
		}
		wantHP := run.Character.CurrentHP + maximumHealing
		if wantHP > run.Character.MaxHP {
			wantHP = run.Character.MaxHP
		}
		if *patch.CurrentHP != wantHP {
			return roguelikeError(http.StatusBadRequest, "invalid_short_rest", "восстановление хитов не совпадает с бросками костей")
		}
	}
	run.Character.CurrentHP = *patch.CurrentHP
	if patch.Resources != nil {
		run.Character.Resources = patch.Resources
	}
	if patch.ActiveEffects != nil {
		run.Character.ActiveEffects = patch.ActiveEffects
	}
	if patch.TurnState != nil {
		run.Character.TurnState = patch.TurnState
	}
	run.Character.RuntimeRevision++
	return nil
}

func restRoguelike(run *RoguelikeRun, request RoguelikeCommandRequest, long bool) error {
	if run.Status != RoguelikeStatusActive || run.Phase != RoguelikePhaseCamp {
		return roguelikeError(http.StatusConflict, "camp_required", "отдых доступен только в лагере")
	}
	rawRuntime, exists := request.Payload["runtime"]
	if !exists {
		return roguelikeError(http.StatusBadRequest, "runtime_required", "нет рассчитанного результата отдыха")
	}
	raw, err := json.Marshal(rawRuntime)
	if err != nil {
		return err
	}
	var patch roguelikeRuntimePatch
	if err = json.Unmarshal(raw, &patch); err != nil {
		return roguelikeError(http.StatusBadRequest, "invalid_runtime", "неверный результат отдыха")
	}
	hitDieRolls := []int{}
	if rawRolls, exists := request.Payload["hit_die_rolls"]; exists {
		raw, marshalErr := json.Marshal(rawRolls)
		if marshalErr != nil || json.Unmarshal(raw, &hitDieRolls) != nil {
			return roguelikeError(http.StatusBadRequest, "invalid_hit_dice", "неверный список бросков костей хитов")
		}
	}
	if long {
		if run.Character.CurrentHP < 1 {
			return roguelikeError(http.StatusConflict, "long_rest_at_zero_hp", "долгий отдых нельзя начать при 0 хитов")
		}
		if run.Supplies < 1 {
			return roguelikeError(http.StatusConflict, "supplies_required", "для долгого отдыха нужны припасы")
		}
		since := (run.GameClockHours-run.LastLongRestHour)*3600 + run.GameClockRemainderSeconds - run.LastLongRestRemainderSeconds
		if since < 16*3600 {
			advanceRoguelikeClock(run, 16*3600-since)
		}
		advanceRoguelikeClock(run, 8*3600)
		run.LastLongRestHour = run.GameClockHours
		run.LastLongRestRemainderSeconds = run.GameClockRemainderSeconds
		run.Supplies--
	} else {
		run.GameClockHours++
	}
	return applyRoguelikeRuntimePatch(run, patch, long, hitDieRolls)
}

func consumeRoguelikeInventoryItem(character *CharacterV3, cardID string) bool {
	if character.InventoryItems == nil {
		return false
	}
	rows := append(InventoryItemRows(nil), (*character.InventoryItems)...)
	for index := range rows {
		if rows[index].CardID != cardID || rows[index].ContainerID != "" || rows[index].Qty < 1 {
			continue
		}
		rows[index].Qty--
		if rows[index].Qty == 0 {
			rows = append(rows[:index], rows[index+1:]...)
		}
		character.InventoryItems = &rows
		return true
	}
	return false
}

func useRoguelikeItem(tx *gorm.DB, run *RoguelikeRun, request RoguelikeCommandRequest) error {
	if run.Status != RoguelikeStatusActive || run.Phase != RoguelikePhaseCamp {
		return roguelikeError(http.StatusConflict, "camp_required", "предмет можно применить между столкновениями")
	}
	if run.Character.CurrentHP < 1 {
		return roguelikeError(http.StatusConflict, "item_use_at_zero_hp", "сначала восстановите попытку с контрольной точки")
	}
	if run.Character.CurrentHP >= run.Character.MaxHP {
		return roguelikeError(http.StatusConflict, "healing_not_needed", "у героя уже полные хиты")
	}
	cardID, err := uuid.Parse(roguelikePayloadString(request, "card_id"))
	if err != nil {
		return roguelikeError(http.StatusBadRequest, "invalid_item", "неверный предмет")
	}
	var card Card
	if err = tx.Select("id", "card_number", "name").First(&card, "id = ?", cardID).Error; err != nil {
		return roguelikeError(http.StatusNotFound, "item_not_found", "предмет не найден")
	}
	dice, bonus := 0, 0
	switch card.CardNumber {
	case roguelikeHealingPotionCard:
		dice, bonus = 2, 2
	case roguelikeGreaterPotionCard:
		dice, bonus = 4, 4
	default:
		return roguelikeError(http.StatusBadRequest, "item_not_usable_in_camp", "этот предмет применяется через боевое действие или экипировку")
	}
	if !consumeRoguelikeInventoryItem(run.Character, cardID.String()) {
		return roguelikeError(http.StatusConflict, "item_unavailable", "этого предмета нет в инвентаре")
	}
	healing := bonus
	for die := 0; die < dice; die++ {
		healing += 1 + roguelikeDeterministicInt(run.RunSeed, "item:"+request.CommandID.String(), die, 4)
	}
	run.Character.CurrentHP += healing
	if run.Character.CurrentHP > run.Character.MaxHP {
		run.Character.CurrentHP = run.Character.MaxHP
	}
	run.Character.RuntimeRevision++
	return nil
}

func confirmRoguelikeLevelUp(run *RoguelikeRun) error {
	if roguelikePartySize(run) > 1 {
		earned := roguelikeLevelForXP(run.Experience)
		// A reward can earn several levels; the Forge still saves them one at
		// a time, with every member confirming the same pending advancement.
		pending := run.PendingLevel
		if pending < 2 || pending > earned {
			return roguelikeError(409, "level_up_not_pending", "Сначала завершите повышение уровня")
		}
		for _, member := range roguelikeCharacters(run) {
			if member.Level != pending {
				return nil
			}
		}
		run.PendingLevel = 0
		checkpoint, err := roguelikeCheckpoint(run, run.Character)
		if err != nil {
			return err
		}
		run.Checkpoint = checkpoint
		return nil
	}
	level := run.Character.Level
	if level < 2 || level > 5 || run.Experience < roguelikeXPThresholds[level-1] {
		return roguelikeError(http.StatusConflict, "level_up_not_earned", "этот уровень ещё не заработан")
	}
	if level > roguelikeLevelForXP(run.Experience) {
		return roguelikeError(http.StatusConflict, "invalid_run_level", "уровень листа не соответствует опыту забега")
	}
	if run.PendingLevel != level {
		return roguelikeError(http.StatusConflict, "level_up_not_pending", "сначала завершите мастер повышения уровня")
	}
	run.PendingLevel = 0
	checkpoint, err := roguelikeCheckpoint(run, run.Character)
	if err != nil {
		return err
	}
	run.Checkpoint = checkpoint
	return nil
}

func restoreRoguelikeCheckpoint(run *RoguelikeRun) error {
	if run.Status != RoguelikeStatusDefeat {
		return roguelikeError(http.StatusConflict, "defeat_required", "повтор доступен только после поражения")
	}
	var snapshot struct {
		Journey                      JSONMap       `json:"journey"`
		JourneyPrivate               JSONMap       `json:"journey_private"`
		Experience                   int           `json:"experience"`
		Gold                         int           `json:"gold"`
		Supplies                     int           `json:"supplies"`
		EncountersWon                int           `json:"encounters_won"`
		GameClockHours               int           `json:"game_clock_hours"`
		GameClockRemainderSeconds    int           `json:"game_clock_remainder_seconds"`
		LastLongRestRemainderSeconds int           `json:"last_long_rest_remainder_seconds"`
		LastLongRestHour             int           `json:"last_long_rest_hour"`
		PaidRefreshCount             int           `json:"paid_refresh_count"`
		PendingLevel                 int           `json:"pending_level"`
		Shop                         JSONMap       `json:"shop"`
		Character                    CharacterV3   `json:"character"`
		Characters                   []CharacterV3 `json:"characters"`
	}
	if err := decodeJSONMap(run.Checkpoint, &snapshot); err != nil {
		return err
	}
	if snapshot.Character.ID != run.CharacterID || snapshot.Character.UserID != run.UserID {
		return fmt.Errorf("roguelike checkpoint character identity mismatch")
	}
	currentRuntimeRevision := run.Character.RuntimeRevision
	avatarURL, sourceTemplateID := run.Character.AvatarURL, run.Character.SourceTemplateID
	*run.Character = snapshot.Character
	// Checkpoints restore gameplay, not later edits to descriptive artwork.
	run.Character.AvatarURL, run.Character.SourceTemplateID = avatarURL, sourceTemplateID
	run.Character.RuntimeRevision = currentRuntimeRevision + 1
	if roguelikePartySize(run) > 1 {
		if len(snapshot.Characters) != len(run.Characters) {
			return fmt.Errorf("incomplete party checkpoint")
		}
		for _, member := range run.Characters {
			if member.ID == run.CharacterID {
				continue
			}
			found := false
			for _, saved := range snapshot.Characters {
				if saved.ID == member.ID && saved.UserID == run.UserID {
					revision, avatar, template := member.RuntimeRevision, member.AvatarURL, member.SourceTemplateID
					*member = saved
					member.RuntimeRevision = revision + 1
					member.AvatarURL = avatar
					member.SourceTemplateID = template
					found = true
					break
				}
			}
			if !found {
				return fmt.Errorf("party checkpoint identity mismatch")
			}
		}
	}
	run.Experience = snapshot.Experience
	run.Gold = snapshot.Gold
	run.Supplies = snapshot.Supplies
	run.EncountersWon = snapshot.EncountersWon
	run.GameClockHours = snapshot.GameClockHours
	run.GameClockRemainderSeconds = snapshot.GameClockRemainderSeconds
	run.LastLongRestRemainderSeconds = snapshot.LastLongRestRemainderSeconds
	run.LastLongRestHour = snapshot.LastLongRestHour
	run.PaidRefreshCount = snapshot.PaidRefreshCount
	run.PendingLevel = snapshot.PendingLevel
	run.Shop = snapshot.Shop
	if run.Mode == urvinMode {
		run.Journey = snapshot.Journey
		run.JourneyPrivate = snapshot.JourneyPrivate
		// An event may have turned into combat after the entrance checkpoint.
		// Retain that encounter and resume it, rather than charge/reward a second
		// event choice against the same frozen enemies.
		if kind, ok := run.Encounter["urvin_room"].(string); ok && kind != "" {
			j, err := urvinJourney(run)
			if err != nil {
				return err
			}
			if node := j.current(); node != nil {
				node.ResolvedKind = kind
				if j.Event != nil {
					j.Event.Finished = true
				}
			}
			if err := saveUrvinJourney(run, j); err != nil {
				return err
			}
		}
	}
	run.LastReward = JSONMap{}
	run.CombatEnvelope = JSONMap{}
	run.CombatCatalog = JSONMap{}
	run.Attempt++
	run.Status = RoguelikeStatusActive
	run.Phase = RoguelikePhaseCamp
	return nil
}

func finishRoguelikeVictory(run *RoguelikeRun) error {
	if run.Status != RoguelikeStatusActive || run.Phase != RoguelikePhaseCamp || run.Experience < roguelikeVictoryXP || run.Character.Level != 5 {
		return roguelikeError(http.StatusConflict, "victory_not_ready", "для победы нужен персонаж 5 уровня и 14 000 опыта")
	}
	run.Status = RoguelikeStatusVictory
	run.Phase = RoguelikePhaseEnded
	return nil
}

func applyRoguelikeCommand(tx *gorm.DB, run *RoguelikeRun, request RoguelikeCommandRequest) error {
	if run.Character == nil {
		return fmt.Errorf("roguelike character is missing")
	}
	if err := urvinCommandAllowed(run, request.Type); err != nil {
		return err
	}
	if request.Type == "buy" || request.Type == "buy_cart" || request.Type == "sell" || request.Type == "pin" || request.Type == "refresh_shop" {
		if run.Status != RoguelikeStatusActive || run.Phase != RoguelikePhaseCamp {
			return roguelikeError(409, "camp_required", "магазин доступен только в лагере активного забега")
		}
	}
	switch request.Type {
	case "enter_room":
		return enterUrvinRoom(tx, run, roguelikePayloadString(request, "node_id"))
	case "leave_room", "resume_room", "claim_stash", "event_choice", "event_roll", "event_resolve", "event_continue":
		return applyUrvinRoomCommand(tx, run, request)
	case "start_encounter":
		return startRoguelikeEncounter(tx, run)
	case "complete_encounter":
		return completeRoguelikeEncounter(tx, run)
	case "buy":
		return buyRoguelikeOffer(tx, run, roguelikePayloadString(request, "offer_id"))
	case "buy_cart":
		lines, err := decodeRoguelikeCart(request)
		if err != nil {
			return err
		}
		return buyRoguelikeCart(tx, run, lines)
	case "transfer_item":
		return transferRoguelikeItem(tx, run, request)
	case "sell":
		return sellRoguelikeItem(tx.Statement.Context, tx, roguelikeWorkerClient{URL: os.Getenv("RULES_WORKER_URL"), Token: os.Getenv("RULES_WORKER_TOKEN")}, run, request)
	case "pin":
		return pinRoguelikeOffer(run, roguelikePayloadString(request, "offer_id"))
	case "refresh_shop":
		return refreshRoguelikeShop(tx, run)
	case "short_rest":
		return restRoguelike(run, request, false)
	case "long_rest":
		return restRoguelike(run, request, true)
	case "use_item":
		return useRoguelikeItem(tx, run, request)
	case "confirm_level_up":
		return confirmRoguelikeLevelUp(run)
	case "retry":
		return restoreRoguelikeCheckpoint(run)
	case "victory":
		return finishRoguelikeVictory(run)
	default:
		return roguelikeError(http.StatusBadRequest, "unknown_command", "неизвестная команда забега")
	}
}

func (rc *RoguelikeController) Command(c *gin.Context) {
	userID, ok := requireCharacterV3UserID(c)
	if !ok {
		return
	}
	runID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		writeGameplayError(c, http.StatusBadRequest, "invalid_run_id", gin.H{"error": "неверный ID забега"})
		return
	}
	var request RoguelikeCommandRequest
	if err = c.ShouldBindJSON(&request); err != nil || request.CommandID == uuid.Nil || strings.TrimSpace(request.Type) == "" {
		writeGameplayError(c, http.StatusBadRequest, "invalid_command", gin.H{"error": "неверная команда забега"})
		return
	}
	requestHash, err := roguelikeCommandRequestHash(request)
	if err != nil {
		writeGameplayError(c, http.StatusBadRequest, "invalid_command", gin.H{"error": "неверная команда забега"})
		return
	}
	if combatAsyncEnabled() && rc.combatCache != nil {
		if frame, background, replayErr := rc.combatCache.replay(runID, userID, request.CommandID, requestHash); replayErr != nil {
			writeRoguelikeError(c, replayErr)
			return
		} else if frame != nil {
			c.Set("combat_wire_base_run", frame)
			c.Set("combat_wire_base_command_id", request.CommandID.String())
			performanceAdd(c.Request.Context(), "combat_receipt_cache_hit", 1)
			status := "saved"
			if background {
				status = "background"
			}
			c.Header("X-Combat-Persistence", status)
			writeCombatRunResponse(c, frame)
			return
		}
		rc.preparePendingCombat(c, runID, userID, request)
		slot, release, err := rc.combatCache.acquire(c.Request.Context(), runID, userID)
		if err != nil {
			writeRoguelikeError(c, err)
			return
		}
		defer release()
		if request.Type == "combat_intent" {
			rc.cachedCombatCommand(c, slot, runID, userID, request, requestHash)
			return
		}
	}
	if request.Type == "initialize_combat" || request.Type == "combat_intent" || request.Type == "upgrade_combat_rules" || request.Type == "short_rest" || request.Type == "long_rest" || request.Type == "bind_weapon" || request.Type == "recall_weapon" || request.Type == "camp_action" || request.Type == "camp_turn" || request.Type == "use_item" {
		rc.trustedCombatCommand(c, runID, userID, request, requestHash)
		return
	}
	var response JSONMap
	err = rc.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		// Serialize the same accepted command before receipt lookup. A concurrent
		// retry receives the receipt after the first commit rather than a stale
		// run revision; unrelated commands still use ordinary run/actor locks.
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", userID.String()+":"+runID.String()+":"+request.CommandID.String()).Error; err != nil {
			return err
		}
		var receipt RoguelikeCommandReceipt
		receiptResult := tx.Where("run_id = ? AND user_id = ? AND command_id = ?", runID, userID, request.CommandID).First(&receipt)
		if receiptResult.Error == nil {
			if receipt.CommandType != request.Type || receipt.RequestHash != requestHash {
				return roguelikeError(http.StatusConflict, "command_id_reused", "ID команды уже использован для другой операции")
			}
			response = receipt.Response
			return nil
		}
		if !errors.Is(receiptResult.Error, gorm.ErrRecordNotFound) {
			return receiptResult.Error
		}
		run, loadErr := ownedRoguelikeRun(tx, runID, userID, true)
		if loadErr != nil {
			return loadErr
		}
		if request.ExpectedRevision != run.Revision {
			return roguelikeError(http.StatusConflict, "run_revision_conflict", "состояние забега изменилось в другой вкладке")
		}
		if applyErr := applyRoguelikeCommand(tx, run, request); applyErr != nil {
			return applyErr
		}
		run.Revision++
		if err = saveRoguelikeParty(tx, run); err != nil {
			return err
		}
		if err = saveRoguelikeRun(tx, run); err != nil {
			return err
		}
		accepted, loadErr := ownedRoguelikeRun(tx, runID, userID, false)
		if loadErr != nil {
			return loadErr
		}
		response, err = roguelikeRunResponse(accepted)
		if err != nil {
			return err
		}
		return tx.Create(&RoguelikeCommandReceipt{
			RunID: runID, UserID: userID, CommandID: request.CommandID,
			CommandType: request.Type, RequestHash: requestHash, Response: response, Request: nonNilRoguelikeMap(request.Payload),
		}).Error
	})
	if err != nil {
		writeRoguelikeError(c, err)
		return
	}
	c.JSON(http.StatusOK, response)
}
