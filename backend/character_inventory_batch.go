package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Each operation has one source, one destination and an explicit quantity per
// stack. Never accept placement, equipment, money or resource patches here.
const maxInventoryBatch = 64

type inventoryBatchLine struct {
	CardID   string `json:"card_id"`
	Quantity int    `json:"quantity"`
}

func validateBatchLines(lines []inventoryBatchLine) error {
	if len(lines) == 0 || len(lines) > maxInventoryBatch {
		return roguelikeError(400, "invalid_batch", "Выберите от 1 до 64 стопок")
	}
	seen := map[string]bool{}
	for _, line := range lines {
		if !canonicalRuntimeInventoryUUID(line.CardID) || seen[line.CardID] || line.Quantity < 1 || line.Quantity > 10000 {
			return roguelikeError(400, "invalid_batch", "Проверьте количество и повторы предметов")
		}
		seen[line.CardID] = true
	}
	return nil
}

// Legacy single-item commands keep their payload and receipt hashes.
func tradeLines(payload JSONMap, actor *CharacterV3) ([]inventoryBatchLine, error) {
	raw, batch := payload["lines"]
	if !batch {
		id, _ := payload["card_id"].(string)
		n, valid := numberFromJSON(payload["quantity"])
		if !valid {
			return nil, roguelikeError(400, "invalid_quantity", "Неверное количество предметов")
		}
		lines := []inventoryBatchLine{{CardID: id, Quantity: n}}
		return lines, validateBatchLines(lines)
	}
	_, legacyID := payload["card_id"]
	_, legacyQty := payload["quantity"]
	body, err := json.Marshal(raw)
	var lines []inventoryBatchLine
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if legacyID || legacyQty || err != nil || decoder.Decode(&lines) != nil {
		return nil, roguelikeError(400, "invalid_batch", "Некорректный список предметов")
	}
	if err := validateBatchLines(lines); err != nil {
		return nil, err
	}
	if err := checkInventoryRevision(payload["expected_runtime_revision"], actor); err != nil {
		return nil, err
	}
	return lines, nil
}

func checkInventoryRevision(value any, character *CharacterV3) error {
	revision, ok := numberFromJSON(value)
	if !ok || revision < 0 {
		return roguelikeError(400, "invalid_revision", "Не указана версия инвентаря")
	}
	if int64(revision) != character.RuntimeRevision {
		return roguelikeError(409, "runtime_revision_conflict", "Инвентарь изменился. Обновите список и проверьте выбор")
	}
	if character.CurrentEncounterID != nil || characterSaleCombatActive(character.TurnState) {
		return roguelikeError(409, "character_in_combat", "Сначала завершите бой")
	}
	return nil
}

func inventoryWorkerError(err error) error {
	var rejected *roguelikeWorkerRejection
	status := workerHTTPPattern.FindStringSubmatch(err.Error())
	if errors.As(err, &rejected) || len(status) > 1 && status[1] == "422" {
		return roguelikeError(422, "inventory_rejected", "Проверьте доступность предметов, ограничения экипировки и вместимость контейнера")
	}
	return err
}

func inventoryClient() roguelikeWorkerClient {
	return roguelikeWorkerClient{URL: os.Getenv("RULES_WORKER_URL"), Token: os.Getenv("RULES_WORKER_TOKEN")}
}

func validateOutgoingBatch(tx *gorm.DB, actor *CharacterV3, lines []inventoryBatchLine) (map[string]Card, error) {
	ids := make([]string, 0, len(lines))
	filled := map[string]bool{}
	if actor.InventoryItems != nil {
		for _, row := range *actor.InventoryItems {
			filled[row.ContainerID] = true
		}
	}
	turn := cloneJSONMapValue(actor.TurnState)
	for _, line := range lines {
		if filled[line.CardID] {
			return nil, roguelikeError(409, "container_not_empty", "Сначала освободите контейнер")
		}
		if roguelikePartyBoundItem(turn, line.CardID) {
			return nil, roguelikeError(409, "item_bound", "Сначала прекратите связь с предметом")
		}
		if deployedSaleItem(turn, line.CardID) {
			return nil, roguelikeError(409, "item_deployed", "Сначала верните размещённый предмет в инвентарь")
		}
		ids = append(ids, line.CardID)
	}
	var rows []Card
	if err := tx.Clauses(clause.Locking{Strength: "SHARE"}).Order("id").Where("id IN ?", ids).Find(&rows).Error; err != nil {
		return nil, err
	}
	if len(rows) != len(ids) {
		return nil, roguelikeError(404, "item_not_found", "Предмет не найден")
	}
	cards := make(map[string]Card, len(rows))
	for _, card := range rows {
		cards[card.ID.String()] = card
	}
	return cards, nil
}

// A worker may be on the previous release. Require exact physical placement
// and unchanged equipped slots before accepting its recalculated grants.
func inventoryProjection(ctx context.Context, tx *gorm.DB, actor *CharacterV3, mutation map[string]any, expected InventoryItemRows) (*CharacterV3, error) {
	if err := validateRuntimeCommandInventoryRows(&expected); err != nil {
		return nil, roguelikeError(409, "invalid_inventory", "Проверьте размер и состав инвентаря")
	}
	result, err := executeRoguelikeCampInventoryWorker(ctx, tx, inventoryClient(), actor, mutation)
	if err != nil {
		return nil, inventoryWorkerError(err)
	}
	if version, _ := numberFromJSON(result.Trace["inventoryBatch"]); version != 1 {
		return nil, roguelikeError(503, "inventory_upgrade_pending", "Сервис инвентаря обновляется. Повторите сохранение позже")
	}
	next := *actor
	if err := applyTrustedRoguelikePatch(&next, result.Patch); err != nil {
		return nil, err
	}
	if next.InventoryItems == nil || validateRuntimeCommandInventoryRows(next.InventoryItems) != nil ||
		next.CurrentHP != actor.CurrentHP || result.ElapsedSeconds != 0 || result.GoldSpent != 0 ||
		len(*next.InventoryItems) != len(expected) {
		return nil, fmt.Errorf("invalid inventory projection")
	}
	want := map[string]int{}
	for _, row := range expected {
		want[runtimeInventoryIdentity(row)] = row.Qty
	}
	for _, row := range *next.InventoryItems {
		if want[runtimeInventoryIdentity(row)] != row.Qty {
			return nil, fmt.Errorf("unexpected inventory placement")
		}
	}
	slots := func(equipment *JSONMap) JSONMap {
		m := cloneJSONMapValue(equipment)
		for slot, id := range m {
			if id == nil || id == "" {
				delete(m, slot)
			}
		}
		return m
	}
	if !roguelikeJSONEqual(slots(actor.Equipment), slots(next.Equipment)) {
		return nil, fmt.Errorf("unexpected change of equipment")
	}
	return &next, nil
}

// The same reduction is used for transfers and both directions of a
// container move. It never falls back to another copy of a selected item.
func takeInventoryBatch(actor *CharacterV3, from string, lines []inventoryBatchLine) (*CharacterV3, error) {
	if actor.InventoryItems == nil || validateRuntimeCommandInventoryRows(actor.InventoryItems) != nil {
		return nil, roguelikeError(409, "item_unavailable", "Не удалось проверить содержимое инвентаря")
	}
	take := map[string]int{}
	for _, line := range lines {
		take[line.CardID] = line.Quantity
	}
	next := *actor
	rows := InventoryItemRows{}
	for _, row := range *actor.InventoryItems {
		if row.ContainerID == from && take[row.CardID] > 0 && take[row.CardID] <= row.Qty {
			row.Qty -= take[row.CardID]
			delete(take, row.CardID)
		}
		if row.Qty > 0 {
			rows = append(rows, row)
		}
	}
	if len(take) > 0 {
		return nil, roguelikeError(409, "item_unavailable", "Предмета нет в указанном количестве")
	}
	next.InventoryItems = &rows
	return &next, nil
}

type characterInventoryMove struct {
	CommandID               string               `json:"command_id"`
	ExpectedRuntimeRevision *int64               `json:"expected_runtime_revision"`
	RoguelikeRunID          string               `json:"roguelike_run_id,omitempty"`
	ExpectedRunRevision     *int64               `json:"expected_run_revision,omitempty"`
	ContainerID             string               `json:"container_id"`
	Direction               string               `json:"direction"`
	Lines                   []inventoryBatchLine `json:"lines"`
}

func moveInventoryBatch(ctx context.Context, tx *gorm.DB, actor *CharacterV3, request characterInventoryMove) (*CharacterV3, error) {
	var container Card
	if err := tx.Clauses(clause.Locking{Strength: "SHARE"}).First(&container, "id = ?", request.ContainerID).Error; err != nil || container.Type == nil || *container.Type != "container" {
		return nil, roguelikeError(409, "container_missing", "Контейнер не найден")
	}
	from, to := "", request.ContainerID
	if request.Direction == "out" {
		from, to = to, from
	}
	candidate, err := takeInventoryBatch(actor, from, request.Lines)
	if err != nil {
		return nil, err
	}
	found := false
	for _, row := range *actor.InventoryItems {
		if row.CardID == request.ContainerID {
			found = true
		}
	}
	if !found {
		return nil, roguelikeError(409, "container_missing", "Контейнера нет в инвентаре")
	}
	for _, line := range request.Lines {
		if line.CardID == request.ContainerID {
			return nil, roguelikeError(400, "invalid_container", "Нельзя поместить контейнер в себя")
		}
		rows := *candidate.InventoryItems
		merged := false
		for i := range rows {
			if rows[i].ContainerID == to && rows[i].CardID == line.CardID {
				rows[i].Qty += line.Quantity
				merged = true
				break
			}
		}
		if !merged {
			*candidate.InventoryItems = append(rows, InventoryItemRow{CardID: line.CardID, ContainerID: to, Qty: line.Quantity})
		}
	}
	return inventoryProjection(ctx, tx, actor, map[string]any{"move": map[string]any{
		"containerId": request.ContainerID, "direction": request.Direction, "lines": request.Lines,
	}}, *candidate.InventoryItems)
}

func (cc *CharacterV3Controller) MoveInventoryBatch(c *gin.Context) {
	userID, ok := requireCharacterV3UserID(c)
	if !ok || cc.rejectLegacyPublicIdentity(c, userID) {
		return
	}
	characterID, err := uuid.Parse(c.Param("id"))
	if err != nil {
		c.JSON(400, gin.H{"error": "Неверный ID персонажа"})
		return
	}
	raw, err := c.GetRawData()
	_, canonical, parseErr := canonicalizeRawJSON(raw)
	var request characterInventoryMove
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err != nil || parseErr != nil || decoder.Decode(&request) != nil || request.ExpectedRuntimeRevision == nil ||
		!canonicalRuntimeInventoryUUID(request.CommandID) || !canonicalRuntimeInventoryUUID(request.ContainerID) ||
		(request.Direction != "in" && request.Direction != "out") || validateBatchLines(request.Lines) != nil ||
		(request.RoguelikeRunID != "" && (!canonicalRuntimeInventoryUUID(request.RoguelikeRunID) || request.ExpectedRunRevision == nil)) ||
		(request.RoguelikeRunID == "" && request.ExpectedRunRevision != nil) {
		c.JSON(400, gin.H{"error": "Неверная команда перемещения"})
		return
	}
	commandID := uuid.MustParse(request.CommandID)
	hash := canonicalSHA256([]byte(characterID.String() + ":inventory-move:" + string(canonical)))
	var response JSONMap
	err = cc.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", userID.String()+":"+commandID.String()).Error; err != nil {
			return err
		}
		// Follow the campaign command lock order: run before its character.
		if request.RoguelikeRunID != "" {
			var run RoguelikeRun
			if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Select("id").First(&run, "id = ? AND user_id = ?", request.RoguelikeRunID, userID).Error; err != nil {
				return roguelikeError(403, "run_forbidden", "Нет доступа к забегу")
			}
		}
		var actor CharacterV3
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&actor, "id = ?", characterID).Error; err != nil {
			return invalidEquipmentAccess()
		}
		if err := equipmentOwner(tx, userID, actor); err != nil {
			return err
		}
		var e error
		response, e = equipmentReceipt(tx, userID, commandID, hash)
		if e != nil || response != nil {
			return e
		}
		if e = checkInventoryRevision(*request.ExpectedRuntimeRevision, &actor); e != nil {
			return e
		}
		if actor.CharacterType != "dungeon_crawl" && request.RoguelikeRunID != "" {
			return invalidEquipmentAccess()
		}
		run, e := authorizeRoguelikeCharacterMutation(tx, actor, userID, request.RoguelikeRunID, roguelikeIntentCamp)
		if e != nil {
			return e
		}
		if run != nil && (actor.UserID != userID || request.ExpectedRunRevision == nil || run.Revision != *request.ExpectedRunRevision) {
			return staleEquipmentInput()
		}
		next, e := moveInventoryBatch(c.Request.Context(), tx, &actor, request)
		if e != nil {
			return e
		}
		if e = tx.Omit("User", "Group").Save(next).Error; e != nil {
			return e
		}
		next.AccessMode = characterV3AccessOwner
		response, e = responseToJSONMap(CharacterRuntimeCommandResponse{CommandID: request.CommandID, Participants: []CharacterRuntimeCommandParticipantResponse{{CharacterID: characterID.String(), RuntimeRevision: next.RuntimeRevision, Character: *next}}})
		if e != nil {
			return e
		}
		return tx.Create(&CharacterRuntimeCommandRecord{UserID: userID, CommandID: commandID, RequestHash: hash, RulesetRef: JSONMap{"operation": "inventory-move"}, Response: response}).Error
	})
	if err != nil {
		var runtimeError *characterRuntimeCommandError
		if errors.As(err, &runtimeError) {
			writeCharacterRuntimeCommandError(c, err)
		} else {
			writeRoguelikeError(c, err)
		}
		return
	}
	c.JSON(http.StatusOK, response)
}
