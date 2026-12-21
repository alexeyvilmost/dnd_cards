package main

import (
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Identity only: HP, inventory and resources remain in the canonical sheets.
type roguelikePartyMember struct {
	CharacterID       uuid.UUID `json:"character_id"`
	SourceCharacterID uuid.UUID `json:"source_character_id"`
}

func roguelikePartyMembers(run *RoguelikeRun) []roguelikePartyMember {
	var party struct {
		Members []roguelikePartyMember `json:"members"`
	}
	if len(run.Party) > 0 {
		if err := decodeJSONMap(run.Party, &party); err != nil || len(party.Members) == 0 {
			return nil // A malformed non-legacy party must never silently become solo.
		}
	}
	if len(party.Members) == 0 {
		return []roguelikePartyMember{{run.CharacterID, run.SourceCharacterID}}
	}
	return party.Members
}
func roguelikePartySize(run *RoguelikeRun) int { return len(roguelikePartyMembers(run)) }

func roguelikeOccupiedSources(runs []RoguelikeRun) []string {
	seen := map[string]bool{}
	for i := range runs {
		for _, member := range roguelikePartyMembers(&runs[i]) {
			if member.SourceCharacterID != uuid.Nil {
				seen[member.SourceCharacterID.String()] = true
			}
		}
	}
	ids := make([]string, 0, len(seen))
	for id := range seen {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}
func roguelikeHasCharacter(run *RoguelikeRun, id uuid.UUID) bool {
	for _, m := range roguelikePartyMembers(run) {
		if m.CharacterID == id {
			return true
		}
	}
	return false
}
func roguelikeCharacters(run *RoguelikeRun) []*CharacterV3 {
	if len(run.Characters) > 0 {
		return run.Characters
	}
	if run.Character != nil {
		return []*CharacterV3{run.Character}
	}
	return nil
}
func loadRoguelikeParty(tx *gorm.DB, run *RoguelikeRun, lock bool) error {
	members := roguelikePartyMembers(run)
	if len(members) < 1 || len(members) > 6 || members[0].CharacterID != run.CharacterID {
		return fmt.Errorf("invalid party identity")
	}
	ids := []uuid.UUID{}
	seen := map[uuid.UUID]bool{}
	for _, m := range members {
		if m.CharacterID == uuid.Nil || seen[m.CharacterID] {
			return fmt.Errorf("invalid party member")
		}
		seen[m.CharacterID] = true
		ids = append(ids, m.CharacterID)
	}
	var rows []*CharacterV3
	q := tx.Where("id IN ? AND user_id = ?", ids, run.UserID).Order("id")
	if lock {
		q = q.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	if err := q.Find(&rows).Error; err != nil {
		return err
	}
	if len(rows) != len(ids) {
		return fmt.Errorf("party sheet missing")
	}
	byID := map[uuid.UUID]*CharacterV3{}
	for _, c := range rows {
		c.AccessMode = characterV3AccessOwner
		byID[c.ID] = c
	}
	run.Characters = nil
	for _, id := range ids {
		run.Characters = append(run.Characters, byID[id])
	}
	run.Character = byID[run.CharacterID]
	return nil
}
func saveRoguelikeParty(tx *gorm.DB, run *RoguelikeRun, selected ...map[uuid.UUID][]string) error {
	for _, c := range roguelikeCharacters(run) {
		query := tx.Omit("User", "Group")
		if len(selected) > 0 {
			columns, ok := selected[0][c.ID]
			if len(selected) != 1 || !ok || len(columns) == 0 {
				return fmt.Errorf("missing authoritative runtime columns")
			}
			query = query.Select(columns)
		}
		if err := query.Save(c).Error; err != nil {
			return err
		}
	}
	return nil
}
func validatePartySources(ids []uuid.UUID) error {
	if len(ids) < 1 || len(ids) > 6 {
		return roguelikeError(http.StatusBadRequest, "invalid_party_size", "В группе должно быть от 1 до 6 персонажей")
	}
	seen := map[uuid.UUID]bool{}
	for _, id := range ids {
		if id == uuid.Nil || seen[id] {
			return roguelikeError(http.StatusBadRequest, "duplicate_party_member", "Участники группы должны быть разными персонажами")
		}
		seen[id] = true
	}
	return nil
}
func createRoguelikeParty(tx *gorm.DB, userID uuid.UUID, ids []uuid.UUID) (*RoguelikeRun, error) {
	return createRoguelikePartyWithTemplates(tx, userID, ids, nil)
}

func createRoguelikePartyWithTemplates(tx *gorm.DB, userID uuid.UUID, ids []uuid.UUID, templates []RoguelikeTemplateSource) (*RoguelikeRun, error) {
	return createRoguelikePartyFromSelection(tx, userID, ids, CreateRoguelikeRunRequest{Templates: templates})
}

func createRoguelikePartyFromSelection(tx *gorm.DB, userID uuid.UUID, ids []uuid.UUID, request CreateRoguelikeRunRequest) (*RoguelikeRun, error) {
	templates := request.Templates
	if len(ids)+len(templates) < 1 || len(ids)+len(templates) > 6 {
		return nil, roguelikeError(400, "invalid_party_size", "В группе должно быть от 1 до 6 персонажей")
	}
	if len(ids) > 0 {
		if err := validatePartySources(ids); err != nil {
			return nil, err
		}
	}
	sorted := append([]uuid.UUID{}, ids...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].String() < sorted[j].String() })
	sources := map[uuid.UUID]CharacterV3{}
	for _, id := range sorted {
		var c CharacterV3
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND user_id = ?", id, userID).First(&c).Error; err != nil {
			return nil, roguelikeError(http.StatusNotFound, "source_not_found", "Персонаж недоступен")
		}
		if err := validateRoguelikeSource(tx, &c, userID); err != nil {
			return nil, err
		}
		sources[id] = c
	}
	fromTemplate := map[uuid.UUID]bool{}
	for _, selection := range templates {
		name := strings.TrimSpace(selection.Name)
		if selection.TemplateID == uuid.Nil || name == "" || len([]rune(name)) > 100 {
			return nil, roguelikeError(400, "invalid_template_source", "Выберите шаблон и имя от 1 до 100 символов")
		}
		var template CharacterTemplate
		if err := tx.First(&template, "id = ?", selection.TemplateID).Error; err != nil {
			return nil, roguelikeError(404, "template_not_found", "Шаблон не найден")
		}
		character, err := characterFromTemplate(template, userID, name)
		if err != nil {
			return nil, err
		}
		if err = validateRoguelikeSource(tx, &character, userID); err != nil {
			return nil, err
		}
		if err = validateCharacterSubclassOwnership(tx, character); err != nil {
			return nil, err
		}
		sources[character.ID] = character
		fromTemplate[character.ID] = true
		ids = append(ids, character.ID)
	}
	return startRoguelikeParty(tx, userID, uuid.New(), ids, sources, fromTemplate, request)
}

func startRoguelikeParty(tx *gorm.DB, userID, runID uuid.UUID, ids []uuid.UUID, sources map[uuid.UUID]CharacterV3, fromTemplate map[uuid.UUID]bool, request CreateRoguelikeRunRequest) (*RoguelikeRun, error) {
	var seed string
	if request.ChallengeCode != "" {
		seed = urvinRouteSeed(request.ChallengeCode)
	} else {
		var err error
		seed, err = newRoguelikeSeed()
		if err != nil {
			return nil, err
		}
	}
	potion, err := roguelikeCardByNumber(tx, roguelikeHealingPotionCard)
	if err != nil {
		return nil, err
	}
	run := &RoguelikeRun{ID: runID, UserID: userID, SourceCharacterID: ids[0], Status: RoguelikeStatusActive, Phase: RoguelikePhaseCamp, Supplies: len(ids), Attempt: 1, LastLongRestHour: -24, RunSeed: seed, Encounter: JSONMap{}, Shop: JSONMap{}, Checkpoint: JSONMap{}, LastReward: JSONMap{}}
	initial := make([]CharacterV3, 0, len(ids))
	members := []roguelikePartyMember{}
	partyMoney := 0
	for _, id := range ids {
		source := sources[id]
		initial = append(initial, source)
		clone := source
		clone.ID = uuid.New()
		clone.GroupID = nil
		clone.Group = nil
		clone.User = User{}
		clone.Name = strings.TrimSpace(source.Name)
		clone.CharacterType = "dungeon_crawl"
		clone.CreatedAt = time.Time{}
		clone.UpdatedAt = time.Time{}
		if err = resetRoguelikeCloneRuntime(&clone); err != nil {
			return nil, err
		}
		addInventoryItem(&clone, potion.ID.String(), 1)
		if err = validateRoguelikeCurrentWeight(tx, &clone); err != nil {
			return nil, err
		}
		// Consolidate every denomination into the shared purse, without loss.
		partyMoney += currencyCopper(&source)
		setCurrencyCopper(&clone, 0)
		run.Characters = append(run.Characters, &clone)
		sourceID := id
		if fromTemplate[id] {
			sourceID = clone.ID
		}
		members = append(members, roguelikePartyMember{clone.ID, sourceID})
	}
	run.Character = run.Characters[0]
	run.CharacterID = run.Character.ID
	run.SourceCharacterID = members[0].SourceCharacterID
	run.Gold = partyMoney / 100
	setCurrencyCopper(run.Character, partyMoney)
	run.Party, err = mapFromJSON(map[string]any{"members": members})
	if err != nil {
		return nil, err
	}
	for _, c := range run.Characters {
		if err = tx.Omit("User", "Group").Create(c).Error; err != nil {
			return nil, err
		}
		c.AccessMode = characterV3AccessOwner
	}
	run.Shop, err = generateRoguelikeShop(tx, run, 1, nil)
	if err != nil {
		return nil, err
	}
	run.Checkpoint, err = roguelikeCheckpoint(run, run.Character)
	if err != nil {
		return nil, err
	}
	if err = tx.Omit("Character").Create(run).Error; err != nil {
		return nil, err
	}
	if err = configureRoguelikeMode(tx, run, request, initial); err != nil {
		return nil, err
	}
	return run, nil
}

// Transfer an unequipped, unattuned inventory stack; never mint another copy.
func transferRoguelikeItem(tx *gorm.DB, run *RoguelikeRun, request RoguelikeCommandRequest) error {
	if run.Status != RoguelikeStatusActive || run.Phase != RoguelikePhaseCamp {
		return roguelikeError(409, "camp_required", "Передача доступна только в лагере")
	}
	fromID, err := uuid.Parse(roguelikePayloadString(request, "from_character_id"))
	if err != nil {
		return roguelikeError(400, "invalid_member", "Выберите отправителя")
	}
	toID, err := uuid.Parse(roguelikePayloadString(request, "to_character_id"))
	if err != nil || toID == fromID {
		return roguelikeError(400, "invalid_member", "Выберите другого участника")
	}
	var from, to *CharacterV3
	for _, c := range roguelikeCharacters(run) {
		if c.ID == fromID {
			from = c
		}
		if c.ID == toID {
			to = c
		}
	}
	if from == nil || to == nil {
		return roguelikeError(403, "foreign_party_member", "Оба персонажа должны быть участниками забега")
	}
	lines, err := tradeLines(request.Payload, from)
	if err != nil {
		return err
	}
	_, batch := request.Payload["lines"]
	if batch {
		if err := checkInventoryRevision(request.Payload["expected_recipient_revision"], to); err != nil {
			return err
		}
	}
	attuned, err := roguelikeAttunedIDs(from.TurnState)
	if err != nil {
		return err
	}
	for _, line := range lines {
		for _, id := range attuned {
			if id == line.CardID {
				return roguelikeError(409, "item_attuned", "Сначала прекратите настройку на предмет")
			}
		}
	}
	source, err := takeInventoryBatch(from, "", lines)
	if err != nil {
		return err
	}
	if _, err := validateOutgoingBatch(tx, from, lines); err != nil {
		return err
	}
	target := *to
	for _, line := range lines {
		addInventoryItem(&target, line.CardID, line.Quantity)
	}
	if err := validateRoguelikeCurrentWeight(tx, &target); err != nil {
		return err
	}
	// The receipt and both participants are saved by the outer run transaction.
	// Offline installations without a worker retain legacy single-item support.
	if !batch && inventoryClient().URL == "" {
		from.InventoryItems = source.InventoryItems
		to.InventoryItems = target.InventoryItems
		from.RuntimeRevision++
		to.RuntimeRevision++
		return nil
	}
	project := func(before, after *CharacterV3, spent map[string]int) (*CharacterV3, error) {
		return inventoryProjection(tx.Statement.Context, tx, before, map[string]any{
			"placement":     map[string]any{"equipment": cloneJSONMapValue(before.Equipment), "inventoryItems": *after.InventoryItems},
			"incomingSpent": spent,
		}, *after.InventoryItems)
	}
	sent, err := project(from, source, nil)
	if err != nil {
		return err
	}
	// A transferred item must not refill an expended carried resource. Only
	// charges lost with this batch can reduce newly granted recipient capacity.
	spent := map[string]int{}
	oldCurrent, oldMax := cloneJSONMapValue(from.Resources), cloneJSONMapValue(from.MaxResources)
	newCurrent, newMax := cloneJSONMapValue(sent.Resources), cloneJSONMapValue(sent.MaxResources)
	for key, raw := range oldMax {
		previous, _ := numberFromJSON(raw)
		next, _ := numberFromJSON(newMax[key])
		left, ok := numberFromJSON(oldCurrent[key])
		if !ok || previous <= next {
			continue
		}
		remaining, _ := numberFromJSON(newCurrent[key])
		if consumed := previous - next - max(0, left-remaining); consumed > 0 {
			spent[key] = consumed
		}
	}
	received, err := project(to, &target, spent)
	if err != nil {
		return err
	}
	*from = *sent
	*to = *received
	return nil
}
func roguelikePartyBoundItem(value any, cardID string) bool {
	switch v := value.(type) {
	case JSONMap:
		return roguelikePartyBoundItem(map[string]any(v), cardID)
	case map[string]any:
		if v["itemCardId"] == cardID && v["weaponBondActorId"] != nil {
			return true
		}
		for _, child := range v {
			if roguelikePartyBoundItem(child, cardID) {
				return true
			}
		}
	case []any:
		for _, child := range v {
			if roguelikePartyBoundItem(child, cardID) {
				return true
			}
		}
	}
	return false
}
