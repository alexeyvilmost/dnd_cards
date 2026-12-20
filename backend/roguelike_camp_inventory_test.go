package main

import (
	"context"
	"encoding/json"
	"github.com/google/uuid"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestPrintedItemSaleCopper(t *testing.T) {
	for _, row := range []struct {
		price          float64
		currency       string
		quantity, want int
	}{{2.5, "silver", 1, 12}, {2.5, "silver", 2, 25}, {1, "copper", 1, 0}, {1, "copper", 2, 1}, {3, "electrum", 1, 75}, {1.25, "platinum", 1, 625}} {
		price, currency := row.price, row.currency
		got, err := roguelikeSaleCopper(Card{Price: &price, PriceCurrency: &currency}, row.quantity)
		if err != nil || got != row.want {
			t.Fatalf("%+v: %d %v", row, got, err)
		}
	}
	for _, row := range []struct {
		price    *float64
		currency string
		quantity int
	}{{nil, "gold", 1}, {saleTestPrice(-1), "gold", 1}, {saleTestPrice(math.Inf(1)), "gold", 1}, {saleTestPrice(1), "unknown", 1}, {saleTestPrice(1), "gold", 0}} {
		if _, err := roguelikeSaleCopper(Card{Price: row.price, PriceCurrency: &row.currency}, row.quantity); err == nil {
			t.Fatal("invalid sale price accepted")
		}
	}
}
func saleTestPrice(n float64) *float64 { return &n }

func TestSaleWalletPreservesFractionalCurrency(t *testing.T) {
	for _, row := range []struct {
		wallet JSONMap
		want   int
	}{{JSONMap{"gold": 2.5, "silver": 1.2, "copper": 3}, 265}, {JSONMap{"electrum": 0.5, "platinum": 1.25}, 1275}} {
		got, err := saleWalletCopper(&CharacterV3{Currency: &row.wallet})
		if err != nil || got != row.want {
			t.Fatalf("wallet %d %v", got, err)
		}
	}
	for _, wallet := range []JSONMap{{"gold": -1}, {"gold": 0.005}, {"gold": 1e20}, {"gold": "bad"}} {
		if _, err := saleWalletCopper(&CharacterV3{Currency: &wallet}); err == nil {
			t.Fatal("invalid wallet accepted")
		}
	}
}

type saleFixture struct {
	fixture characterV3AccessFixture
	cards   []Card
	run     RoguelikeRun
	calls   *int
	reject  *int
}

func openSaleFixture(t *testing.T, inRun bool) saleFixture {
	t.Helper()
	t.Setenv("JWT_SECRET", characterV3AccessTestSecret)
	f := openCharacterV3AccessFixture(t)
	if err := f.db.AutoMigrate(&RoguelikeRun{}, &RoguelikeCommandReceipt{}, &Card{}, &Action{}); err != nil {
		t.Fatal(err)
	}
	currency := "silver"
	cards := []Card{{ID: uuid.New(), Name: "Grant item A", CardNumber: "QA-sale-a", Price: saleTestPrice(2.5), PriceCurrency: &currency}, {ID: uuid.New(), Name: "Grant item B", CardNumber: "QA-sale-b", Price: saleTestPrice(6), PriceCurrency: &currency}}
	for i := range cards {
		if err := f.db.Create(&cards[i]).Error; err != nil {
			t.Fatal(err)
		}
	}
	hero := f.ownerCharacter
	hero.RuntimeRevision = 7
	hero.InventoryItems = &InventoryItemRows{{CardID: cards[0].ID.String(), Qty: 2}}
	hero.Equipment = &JSONMap{"main_hand": cards[1].ID.String(), "off_hand": cards[1].ID.String()}
	hero.Resources = &JSONMap{"pool_a": 1, "pool_b": 2, "class_pool": 0}
	hero.MaxResources = &JSONMap{"pool_a": 3, "pool_b": 5, "class_pool": 1}
	hero.TurnState = &JSONMap{"attuned_ids": []any{cards[1].ID.String()}}
	setCurrencyCopper(&hero, 1009)
	if inRun {
		hero.CharacterType = "dungeon_crawl"
	}
	if err := f.db.Omit("User", "Group").Save(&hero).Error; err != nil {
		t.Fatal(err)
	}
	f.ownerCharacter = hero
	run := RoguelikeRun{ID: uuid.New(), UserID: f.owner.ID, SourceCharacterID: hero.ID, CharacterID: hero.ID, Status: "active", Phase: "camp", Revision: 1, Gold: 10, RunSeed: "private-fixture", Encounter: JSONMap{}, Shop: JSONMap{}, Checkpoint: JSONMap{}, LastReward: JSONMap{}}
	if inRun {
		if err := f.db.Create(&run).Error; err != nil {
			t.Fatal(err)
		}
		registerRoguelikeRoutes(f.router.Group("/api"), f.auth, NewRoguelikeController(f.db))
	}
	calls, reject := 0, 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if calls == reject {
			w.WriteHeader(http.StatusUnprocessableEntity)
			return
		}
		var body struct {
			Input struct {
				Character CharacterV3 `json:"character"`
				Sale      struct {
					CardID   string `json:"cardId"`
					Quantity int    `json:"quantity"`
				} `json:"sale"`
				Sales []struct {
					CardID   string `json:"cardId"`
					Quantity int    `json:"quantity"`
				} `json:"sales"`
				Move *struct {
					ContainerID string               `json:"containerId"`
					Direction   string               `json:"direction"`
					Lines       []inventoryBatchLine `json:"lines"`
				} `json:"move"`
				Placement *struct {
					Equipment JSONMap           `json:"equipment"`
					Inventory InventoryItemRows `json:"inventoryItems"`
				} `json:"placement"`
			} `json:"input"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if r.URL.Path != "/camp-inventory" || r.Header.Get("Authorization") != "Bearer "+strings.Repeat("i", 32) {
			t.Error("wrong worker routing")
		}
		ch := body.Input.Character
		if ch.AccessMode != characterV3AccessOwner {
			t.Error("locked owned actor must carry server-authorized owner metadata")
		}
		before := JSONMap{"resources": cloneJSONMapValue(ch.Resources), "max_resources": cloneJSONMapValue(ch.MaxResources)}
		resources, maxima := cloneJSONMapValue(ch.Resources), cloneJSONMapValue(ch.MaxResources)
		equipment := cloneJSONMapValue(ch.Equipment)
		rows := InventoryItemRows{}
		if ch.InventoryItems != nil {
			rows = append(rows, (*ch.InventoryItems)...)
		}
		if move := body.Input.Move; move != nil {
			for _, line := range move.Lines {
				from, to := "", move.ContainerID
				if move.Direction == "out" {
					from, to = to, from
				}
				moved := false
				for i := range rows {
					if rows[i].ContainerID == from && rows[i].CardID == line.CardID {
						rows[i].Qty -= line.Quantity
					}
					if rows[i].ContainerID == to && rows[i].CardID == line.CardID {
						rows[i].Qty += line.Quantity
						moved = true
					}
				}
				if !moved {
					rows = append(rows, InventoryItemRow{CardID: line.CardID, Qty: line.Quantity, ContainerID: to})
				}
			}
			filtered := InventoryItemRows{}
			for _, row := range rows {
				if row.Qty > 0 {
					filtered = append(filtered, row)
				}
			}
			rows = filtered
		} else if body.Input.Placement != nil {
			equipment = body.Input.Placement.Equipment
			rows = body.Input.Placement.Inventory
			resources["pool_b"] = 0
			maxima["pool_b"] = 0
		} else {
			sales := body.Input.Sales
			if len(sales) == 0 {
				sales = append(sales, body.Input.Sale)
			}
			for _, sale := range sales {
				remaining := sale.Quantity
				next := InventoryItemRows{}
				for _, row := range rows {
					if row.CardID == sale.CardID {
						n := min(row.Qty, remaining)
						row.Qty -= n
						remaining -= n
					}
					if row.Qty > 0 {
						next = append(next, row)
					}
				}
				rows = next
				if remaining > 0 {
					for slot, id := range equipment {
						if id == sale.CardID {
							equipment[slot] = nil
						}
					}
				}
				owned, _ := roguelikeItemOwnership(&equipment, &rows)
				if owned[sale.CardID] == 0 {
					for i, card := range cards {
						if card.ID.String() == sale.CardID {
							key := []string{"pool_a", "pool_b"}[i]
							resources[key] = 0
							maxima[key] = 0
						}
					}
				}
			}
		}
		patch := JSONMap{"current_hp": ch.CurrentHP, "runtime_revision": ch.RuntimeRevision + 1, "resources": resources, "max_resources": maxima, "equipment": equipment, "inventory_items": rows}
		json.NewEncoder(w).Encode(JSONMap{"status": "ready", "patch": patch, "previousPatch": before, "trace": JSONMap{"inventoryBatch": 1}})
	}))
	t.Cleanup(server.Close)
	t.Setenv("RULES_WORKER_URL", server.URL)
	t.Setenv("RULES_WORKER_TOKEN", strings.Repeat("i", 32))
	return saleFixture{fixture: f, cards: cards, run: run, calls: &calls, reject: &reject}
}

func TestRunItemSaleAtomicRefundReplayAndRejection(t *testing.T) {
	s := openSaleFixture(t, true)
	f := s.fixture
	token := f.token(t, f.owner)
	path := "/api/roguelike/runs/" + s.run.ID.String() + "/commands"
	command := RoguelikeCommandRequest{CommandID: uuid.New(), ExpectedRevision: 1, Type: "sell", Payload: JSONMap{"actor_id": f.ownerCharacter.ID.String(), "card_id": s.cards[0].ID.String(), "quantity": 2, "price": 999999}}
	first := performCharacterV3Request(t, f.router, "POST", path, token, command)
	if first.Code != 200 {
		t.Fatalf("sale: %d %s", first.Code, first.Body)
	}
	again := performCharacterV3Request(t, f.router, "POST", path, token, command)
	if again.Code != 200 || again.Body.String() != first.Body.String() || *s.calls != 1 {
		t.Fatal("sale retry changed receipt or reran worker")
	}
	var hero CharacterV3
	f.db.First(&hero, "id = ?", f.ownerCharacter.ID)
	if hero.RuntimeRevision != 8 || currencyCopper(&hero) != 1034 || len(*hero.InventoryItems) != 0 || (*hero.Resources)["class_pool"] != float64(0) {
		t.Fatal("sale did not commit exact price/resources once")
	}
	var receipts int64
	f.db.Model(&RoguelikeCommandReceipt{}).Count(&receipts)
	if receipts != 1 {
		t.Fatal("duplicate receipt")
	}
	rejected := command
	rejected.CommandID = uuid.New()
	rejected.ExpectedRevision = 2
	rejected.Payload = JSONMap{"actor_id": f.otherCharacter.ID.String(), "card_id": s.cards[1].ID.String(), "quantity": 1}
	if r := performCharacterV3Request(t, f.router, "POST", path, token, rejected); r.Code != 403 {
		t.Fatalf("foreign actor: %d %s", r.Code, r.Body)
	}
	rejected.Payload = JSONMap{"card_id": s.cards[1].ID.String(), "quantity": 1.5}
	if r := performCharacterV3Request(t, f.router, "POST", path, token, rejected); r.Code != 400 {
		t.Fatal("fractional quantity accepted")
	}
	rejected.Payload = JSONMap{"card_id": s.cards[1].ID.String(), "quantity": 1}
	rejected.ExpectedRevision = 1
	if r := performCharacterV3Request(t, f.router, "POST", path, token, rejected); r.Code != 409 {
		t.Fatal("stale revision accepted")
	}
	if r := performCharacterV3Request(t, f.router, "POST", path, f.token(t, f.other), command); r.Code != 404 {
		t.Fatal("foreign owner sale accepted")
	}
	f.db.Model(&RoguelikeRun{}).Where("id = ?", s.run.ID).Update("phase", "combat")
	rejected.ExpectedRevision = 2
	if r := performCharacterV3Request(t, f.router, "POST", path, token, rejected); r.Code != 409 {
		t.Fatal("combat sale accepted")
	}
	if *s.calls != 1 {
		t.Fatal("rejected sales reached worker")
	}
}

func TestOrdinaryItemSaleAuthoritativeReplayAndCombatGuard(t *testing.T) {
	s := openSaleFixture(t, false)
	f := s.fixture
	token := f.token(t, f.owner)
	path := "/api/characters-v3/" + f.ownerCharacter.ID.String() + "/item-sales"
	command := CharacterItemSaleRequest{CommandID: uuid.NewString(), ExpectedRuntimeRevision: 7, CardID: s.cards[1].ID.String(), Quantity: 1}
	first := performCharacterV3Request(t, f.router, "POST", path, token, command)
	if first.Code != 200 {
		t.Fatalf("sale: %d %s", first.Code, first.Body)
	}
	again := performCharacterV3Request(t, f.router, "POST", path, token, command)
	if again.Code != 200 || *s.calls != 1 {
		t.Fatal("ordinary sale reran worker")
	}
	var hero CharacterV3
	f.db.First(&hero, "id = ?", f.ownerCharacter.ID)
	if currencyCopper(&hero) != 1039 || hero.RuntimeRevision != 8 || (*hero.Equipment)["main_hand"] != nil || (*hero.MaxResources)["pool_b"] != float64(0) {
		t.Fatal("equipped sale failed")
	}
	command.CommandID = uuid.NewString()
	command.ExpectedRuntimeRevision = 8
	command.CardID = s.cards[0].ID.String()
	for _, turn := range []JSONMap{{"solo_combat_v1": map[string]any{"outcome": "active"}}, {"canonical_pending_combat_v1": map[string]any{"world": map[string]any{"pendingResolution": map[string]any{"id": "roll"}}}}} {
		f.db.Model(&CharacterV3{}).Where("id = ?", hero.ID).Update("turn_state", turn)
		if r := performCharacterV3Request(t, f.router, "POST", path, token, command); r.Code != 409 {
			t.Fatalf("active continuation sale: %d %s", r.Code, r.Body)
		}
	}
	if r := performCharacterV3Request(t, f.router, "POST", path, f.token(t, f.other), command); r.Code != 403 {
		t.Fatal("foreign owner sale accepted")
	}
	if *s.calls != 1 {
		t.Fatal("blocked ordinary sale reached worker")
	}
}

func TestCampEquipmentCapacityUsesCanonicalProjection(t *testing.T) {
	s := openSaleFixture(t, true)
	f := s.fixture
	hero := f.ownerCharacter
	equipment := JSONMap{"main_hand": nil, "off_hand": nil}
	rows := append(append(InventoryItemRows{}, (*hero.InventoryItems)...), InventoryItemRow{CardID: s.cards[1].ID.String(), Qty: 1})
	resources, maxima := cloneJSONMapValue(hero.Resources), cloneJSONMapValue(hero.MaxResources)
	resources["pool_b"] = 0
	maxima["pool_b"] = 0
	patch := CharacterRuntimeCommandPatch{Equipment: &equipment, InventoryItems: &rows, Resources: &resources, MaxResources: &maxima}
	if err := validateRoguelikeCampEquipmentResources(context.Background(), f.db, hero, patch); err != nil {
		t.Fatal(err)
	}
	maxima["class_pool"] = 99
	if err := validateRoguelikeCampEquipmentResources(context.Background(), f.db, hero, patch); err == nil {
		t.Fatal("forged maximum accepted")
	}
	maxima["class_pool"] = 1
	resources["class_pool"] = 1
	if err := validateRoguelikeCampEquipmentResources(context.Background(), f.db, hero, patch); err == nil {
		t.Fatal("restoration smuggled through item capacity change")
	}
	resources["class_pool"] = 0
	money := JSONMap{"gold": 999}
	patch.Currency = &money
	if err := validateRoguelikeCampEquipmentResources(context.Background(), f.db, hero, patch); err == nil {
		t.Fatal("money smuggled through item capacity change")
	}
}

func TestConcurrentRunSaleReturnsOneExactReceipt(t *testing.T) {
	s := openSaleFixture(t, true)
	f := s.fixture
	token := f.token(t, f.owner)
	path := "/api/roguelike/runs/" + s.run.ID.String() + "/commands"
	command := RoguelikeCommandRequest{CommandID: uuid.New(), ExpectedRevision: 1, Type: "sell", Payload: JSONMap{"card_id": s.cards[0].ID.String(), "quantity": 2}}
	responses := make([]*httptest.ResponseRecorder, 2)
	var wait sync.WaitGroup
	wait.Add(2)
	for i := range responses {
		go func(i int) {
			defer wait.Done()
			responses[i] = performCharacterV3Request(t, f.router, "POST", path, token, command)
		}(i)
	}
	wait.Wait()
	if responses[0].Code != 200 || responses[1].Code != 200 || responses[0].Body.String() != responses[1].Body.String() || *s.calls != 1 {
		t.Fatal("concurrent identical command failed exact receipt replay")
	}
}

func TestSaleRejectsUnpricedBoundDeployedAndNonemptyContainer(t *testing.T) {
	s := openSaleFixture(t, false)
	f := s.fixture
	hero := f.ownerCharacter
	path := "/api/characters-v3/" + hero.ID.String() + "/item-sales"
	token := f.token(t, f.owner)
	command := CharacterItemSaleRequest{CommandID: uuid.NewString(), ExpectedRuntimeRevision: 7, CardID: s.cards[0].ID.String(), Quantity: 1}
	for _, turn := range []JSONMap{{"world": map[string]any{"objects": []any{map[string]any{"itemCardId": command.CardID, "weaponBondActorId": hero.ID.String()}}}}, {"world": map[string]any{"objects": []any{map[string]any{"itemCardId": command.CardID, "deployedToActorId": hero.ID.String()}}}}} {
		f.db.Model(&CharacterV3{}).Where("id = ?", hero.ID).Update("turn_state", turn)
		if res := performCharacterV3Request(t, f.router, "POST", path, token, command); res.Code != 409 {
			t.Fatalf("item restriction accepted: %d", res.Code)
		}
	}
	f.db.Model(&CharacterV3{}).Where("id = ?", hero.ID).Update("turn_state", JSONMap{})
	rows := append(append(InventoryItemRows{}, (*hero.InventoryItems)...), InventoryItemRow{CardID: s.cards[1].ID.String(), Qty: 1, ContainerID: command.CardID})
	f.db.Model(&CharacterV3{}).Where("id = ?", hero.ID).Update("inventory_items", rows)
	if res := performCharacterV3Request(t, f.router, "POST", path, token, command); res.Code != 409 {
		t.Fatal("nonempty container sold")
	}
	f.db.Model(&CharacterV3{}).Where("id = ?", hero.ID).Update("inventory_items", hero.InventoryItems)
	f.db.Model(&Card{}).Where("id = ?", s.cards[0].ID).Update("price", nil)
	if res := performCharacterV3Request(t, f.router, "POST", path, token, command); res.Code != 409 {
		t.Fatal("unpriced item sold")
	}
	if *s.calls != 0 {
		t.Fatal("invalid physical sale reached worker")
	}
}

func TestInventoryBatchSaleAtomicReplay(t *testing.T) {
	for _, run := range []bool{false, true} {
		s := openSaleFixture(t, run)
		f := s.fixture
		lines := []inventoryBatchLine{{s.cards[0].ID.String(), 2}, {s.cards[1].ID.String(), 1}}
		payload := JSONMap{"lines": lines, "expected_runtime_revision": 7, "expected_copper": 55}
		cmdID := uuid.New()
		sell := func() *httptest.ResponseRecorder {
			token := f.token(t, f.owner)
			if run {
				return performCharacterV3Request(t, f.router, "POST", "/api/roguelike/runs/"+s.run.ID.String()+"/commands", token, RoguelikeCommandRequest{
					CommandID: cmdID, Type: "sell", ExpectedRevision: 1, Payload: payload,
				})
			}
			payload["command_id"] = cmdID.String()
			return performCharacterV3Request(t, f.router, "POST", "/api/characters-v3/"+f.ownerCharacter.ID.String()+"/item-sales", token, payload)
		}
		for _, invalid := range [][]inventoryBatchLine{{}, {lines[0], lines[0]}, {{"bad", 1}}, {lines[0], {lines[1].CardID, 0}}} {
			payload["lines"] = invalid
			if res := sell(); res.Code != 400 {
				t.Fatalf("invalid batch: %d %s", res.Code, res.Body)
			}
		}
		payload["lines"] = lines
		delete(payload, "expected_copper")
		if res := sell(); res.Code != 409 {
			t.Fatal("accepted a batch without confirmed price")
		}
		payload["expected_copper"] = 55
		for _, field := range []string{"expected_copper", "expected_runtime_revision"} {
			original := payload[field]
			payload[field] = 0
			if res := sell(); res.Code != 409 {
				t.Fatalf("stale %s accepted: %d", field, res.Code)
			}
			payload[field] = original
		}
		lines[1].Quantity = 2
		if res := sell(); res.Code != 409 || *s.calls != 0 {
			t.Fatal("oversold batch reached worker")
		}
		lines[1].Quantity = 1
		if res := sell(); res.Code != 200 {
			t.Fatalf("batch sale: %d %s", res.Code, res.Body)
		}
		if res := sell(); res.Code != 200 || *s.calls != 1 {
			t.Fatal("batch sale replay reran worker")
		}
		lines[1].Quantity = 2
		if res := sell(); res.Code != 409 {
			t.Fatal("changed sale reused receipt")
		}
		var hero CharacterV3
		f.db.First(&hero, "id = ?", f.ownerCharacter.ID)
		if hero.RuntimeRevision != 8 || currencyCopper(&hero) != 1064 || len(*hero.InventoryItems) != 0 || (*hero.Equipment)["main_hand"] != nil {
			t.Fatal("sale not committed exactly once")
		}
	}
}

func TestInventoryBatchMoveExactSourceAndReplay(t *testing.T) {
	s := openSaleFixture(t, false)
	f := s.fixture
	kind := "container"
	bag := Card{ID: uuid.New(), Name: "Bag", Type: &kind, CardNumber: "QA-bag"}
	if err := f.db.Create(&bag).Error; err != nil {
		t.Fatal(err)
	}
	a, b := s.cards[0].ID.String(), s.cards[1].ID.String()
	rows := InventoryItemRows{{CardID: bag.ID.String(), Qty: 1}, {CardID: a, Qty: 4}, {CardID: a, Qty: 2, ContainerID: bag.ID.String()}, {CardID: b, Qty: 1}}
	if err := f.db.Model(&CharacterV3{}).Where("id = ?", f.ownerCharacter.ID).Update("inventory_items", rows).Error; err != nil {
		t.Fatal(err)
	}
	path := "/api/characters-v3/" + f.ownerCharacter.ID.String() + "/inventory-moves"
	lines := []inventoryBatchLine{{a, 3}, {b, 1}}
	request := JSONMap{"command_id": uuid.NewString(), "expected_runtime_revision": 7, "container_id": bag.ID.String(), "lines": lines, "direction": "in"}
	post := func(user User) *httptest.ResponseRecorder {
		return performCharacterV3Request(t, f.router, "POST", path, f.token(t, user), request)
	}
	if res := post(f.other); res.Code != 403 {
		t.Fatal("foreign inventory readable")
	}
	request["inventory_items"] = rows
	if res := post(f.owner); res.Code != 400 {
		t.Fatal("accepted injected inventory")
	}
	delete(request, "inventory_items")
	request["direction"] = "out"
	if res := post(f.owner); res.Code != 409 || *s.calls != 0 {
		t.Fatal("took copies from another stack")
	}
	request["direction"] = "in"
	if res := post(f.owner); res.Code != 200 {
		t.Fatalf("inventory move: %d %s", res.Code, res.Body)
	}
	if res := post(f.owner); res.Code != 200 || *s.calls != 1 {
		t.Fatal("move replay reran worker")
	}
	request["direction"] = "out"
	if res := post(f.owner); res.Code != 409 {
		t.Fatal("changed move reused receipt")
	}
	request["command_id"] = uuid.NewString()
	if res := post(f.owner); res.Code != 409 {
		t.Fatal("stale move accepted")
	}
	request["expected_runtime_revision"] = 8
	if res := post(f.owner); res.Code != 200 || *s.calls != 2 {
		t.Fatalf("reverse move: %d %s", res.Code, res.Body)
	}
	var hero CharacterV3
	f.db.First(&hero, "id = ?", f.ownerCharacter.ID)
	if hero.RuntimeRevision != 9 || !roguelikeJSONEqual(*hero.InventoryItems, rows) || currencyCopper(&hero) != 1009 {
		t.Fatal("round trip changed inventory or money")
	}
}

func TestInventoryBatchMoveGuardsRunAndCompetingCommands(t *testing.T) {
	s := openSaleFixture(t, true)
	f := s.fixture
	kind := "container"
	bag := Card{ID: uuid.New(), Name: "Field kit", CardNumber: "QA-camp-kit", Type: &kind}
	if err := f.db.Create(&bag).Error; err != nil {
		t.Fatal(err)
	}
	actor := f.ownerCharacter
	rows := InventoryItemRows{{CardID: bag.ID.String(), Qty: 1}, {CardID: s.cards[0].ID.String(), Qty: 2}}
	if err := f.db.Model(&CharacterV3{}).Where("id = ?", actor.ID).Update("inventory_items", rows).Error; err != nil {
		t.Fatal(err)
	}
	path := "/api/characters-v3/" + actor.ID.String() + "/inventory-moves"
	token := f.token(t, f.owner)
	request := JSONMap{"command_id": uuid.NewString(), "expected_runtime_revision": 7, "container_id": bag.ID.String(),
		"direction": "in", "lines": []inventoryBatchLine{{s.cards[0].ID.String(), 1}}}
	post := func(body JSONMap) *httptest.ResponseRecorder {
		return performCharacterV3Request(t, f.router, "POST", path, token, body)
	}
	if res := post(request); res.Code != 409 {
		t.Fatalf("missing run accepted: %d", res.Code)
	}
	request["roguelike_run_id"] = s.run.ID.String()
	request["expected_run_revision"] = 2
	if res := post(request); res.Code != 409 {
		t.Fatalf("wrong run revision accepted: %d", res.Code)
	}
	request["expected_run_revision"] = 1
	setPhase := func(phase string) {
		if err := f.db.Model(&RoguelikeRun{}).Where("id = ?", s.run.ID).Update("phase", phase).Error; err != nil {
			t.Fatal(err)
		}
	}
	setPhase(RoguelikePhaseCombat)
	if res := post(request); res.Code != 409 || *s.calls != 0 {
		t.Fatalf("moved during combat: %d", res.Code)
	}
	setPhase(RoguelikePhaseCamp)
	results := make(chan int, 2)
	for i := 0; i < 2; i++ {
		body := cloneJSONMapValue(&request)
		body["command_id"] = uuid.NewString()
		go func() { results <- post(body).Code }()
	}
	statuses := map[int]int{}
	for i := 0; i < 2; i++ {
		statuses[<-results]++
	}
	if statuses[200] != 1 || statuses[409] != 1 || *s.calls != 1 {
		t.Fatalf("competing moves: %v", statuses)
	}
	var saved CharacterV3
	if err := f.db.First(&saved, "id = ?", actor.ID).Error; err != nil {
		t.Fatal(err)
	}
	if saved.RuntimeRevision != 8 || len(*saved.InventoryItems) != 3 || (*saved.InventoryItems)[1].Qty != 1 {
		t.Fatal("competing move persisted twice")
	}
}

func TestInventoryBatchPartyTransferAtomicAndConflicts(t *testing.T) {
	s := openSaleFixture(t, true)
	f := s.fixture
	from, to := f.ownerCharacter, f.deleteCharacter
	a, b := s.cards[0].ID.String(), s.cards[1].ID.String()
	from.InventoryItems = &InventoryItemRows{{CardID: a, Qty: 2}, {CardID: b, Qty: 1}}
	to.CharacterType = "dungeon_crawl"
	to.RuntimeRevision = 3
	to.InventoryItems = &InventoryItemRows{{CardID: a, Qty: 1}}
	to.Resources = &JSONMap{}
	to.MaxResources = &JSONMap{}
	to.Abilities = &JSONMap{"str": 10}
	for _, actor := range []*CharacterV3{&from, &to} {
		if err := f.db.Omit("User", "Group").Save(actor).Error; err != nil {
			t.Fatal(err)
		}
	}
	party, err := mapFromJSON(map[string]any{"members": []roguelikePartyMember{{from.ID, from.ID}, {to.ID, to.ID}}})
	if err != nil {
		t.Fatal(err)
	}
	if err = f.db.Model(&RoguelikeRun{}).Where("id = ?", s.run.ID).Update("party", party).Error; err != nil {
		t.Fatal(err)
	}
	path := "/api/roguelike/runs/" + s.run.ID.String() + "/commands"
	payload := JSONMap{"from_character_id": from.ID.String(), "to_character_id": to.ID.String(), "lines": []inventoryBatchLine{{a, 1}, {b, 1}}, "expected_runtime_revision": 7, "expected_recipient_revision": 3}
	request := RoguelikeCommandRequest{Type: "transfer_item", ExpectedRevision: 1, CommandID: uuid.New(), Payload: payload}
	token := f.token(t, f.owner)
	post := func() *httptest.ResponseRecorder {
		return performCharacterV3Request(t, f.router, "POST", path, token, request)
	}
	if res := post(); res.Code != 409 {
		t.Fatalf("transferred attuned item: %d %s", res.Code, res.Body)
	}
	f.db.Model(&CharacterV3{}).Where("id = ?", from.ID).Update("turn_state", JSONMap{})
	for _, field := range []string{"expected_runtime_revision", "expected_recipient_revision"} {
		original := payload[field]
		payload[field] = 0
		if res := post(); res.Code != 409 {
			t.Fatalf("stale %s accepted: %d", field, res.Code)
		}
		payload[field] = original
	}
	payload["to_character_id"] = f.otherCharacter.ID.String()
	if res := post(); res.Code != 403 {
		t.Fatal("transferred to foreign hero")
	}
	payload["to_character_id"] = to.ID.String()
	f.db.Model(&Card{}).Where("id IN ?", []string{a, b}).Update("weight", 60)
	if res := post(); res.Code != 409 || *s.calls != 0 {
		t.Fatalf("combined excess weight: %d %s", res.Code, res.Body)
	}
	f.db.Model(&Card{}).Where("id IN ?", []string{a, b}).Update("weight", 1)
	*s.reject = 2
	if res := post(); res.Code != 422 || *s.calls != 2 {
		t.Fatalf("receiver projection rejection: %d %s", res.Code, res.Body)
	}
	var unchangedSender, unchangedReceiver CharacterV3
	f.db.First(&unchangedSender, "id = ?", from.ID)
	f.db.First(&unchangedReceiver, "id = ?", to.ID)
	if unchangedSender.RuntimeRevision != 7 || unchangedReceiver.RuntimeRevision != 3 ||
		!roguelikeJSONEqual(*unchangedSender.InventoryItems, *from.InventoryItems) ||
		!roguelikeJSONEqual(*unchangedReceiver.InventoryItems, *to.InventoryItems) {
		t.Fatal("a rejected recipient projection changed one of the inventories")
	}
	var wait sync.WaitGroup
	responses := make([]*httptest.ResponseRecorder, 2)
	for i := range responses {
		wait.Add(1)
		go func(i int) { defer wait.Done(); responses[i] = post() }(i)
	}
	wait.Wait()
	for _, res := range responses {
		if res.Code != 200 {
			t.Fatalf("transfer: %d %s", res.Code, res.Body)
		}
	}
	if *s.calls != 4 || responses[0].Body.String() != responses[1].Body.String() {
		t.Fatal("concurrent transfer reran worker")
	}
	var sender, recipient CharacterV3
	f.db.First(&sender, "id = ?", from.ID)
	f.db.First(&recipient, "id = ?", to.ID)
	if sender.RuntimeRevision != 8 || recipient.RuntimeRevision != 4 || !roguelikeJSONEqual(*sender.InventoryItems, InventoryItemRows{{CardID: a, Qty: 1}}) ||
		!roguelikeJSONEqual(*recipient.InventoryItems, InventoryItemRows{{CardID: a, Qty: 2}, {CardID: b, Qty: 1}}) {
		t.Fatal("invalid group postimage")
	}
}
