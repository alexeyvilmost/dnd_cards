package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

const (
	privateCopyLimit    = 512 << 10
	privateLabLimit     = 10 << 20
	privateAccountLimit = 50 << 20
	maxCopyRevision     = 1<<53 - 1
)

type privateCopyKey struct {
	Owner       uuid.UUID
	Kind, Scope string
}

type privateCopyResponse struct {
	Revision  int64           `json:"revision"`
	UpdatedAt *time.Time      `json:"updatedAt,omitempty"`
	Document  json.RawMessage `gorm:"-" json:"document,omitempty"`
}

var errCopyConflict = errors.New("private copy revision differs")
var errCopyQuota = errors.New("private copy quota exceeded")

func registerPrivateCopyRoutes(r *gin.Engine, auth *AuthService, db *gorm.DB) {
	// Scene data has a larger body limit than the general API. Both limits
	// apply to chunked and fixed-length bodies before decoding any document.
	group := r.Group("/api/private-copies", MutationAuditMiddleware(), func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		c.Writer.Header().Add("Vary", "Authorization, X-Copy-Owner")
		c.Next()
	}, StrictAuthMiddleware(auth))
	handle := func(c *gin.Context) {
		owner, err := GetCurrentUserID(c)
		if err != nil || len(c.Request.Header.Values("X-Copy-Owner")) != 1 || owner.String() != c.GetHeader("X-Copy-Owner") {
			c.JSON(403, gin.H{"error": "Аккаунт изменился. Обновите страницу."})
			return
		}
		key := privateCopyKey{owner, c.Param("kind"), c.Param("scope")}
		valid := (key.Kind == "library" || key.Kind == "handouts") && key.Scope == "self"
		if key.Kind == "lab" || key.Kind == "sheet" {
			id, err := uuid.Parse(key.Scope)
			valid = err == nil && id != uuid.Nil && id.String() == key.Scope
		}
		if !valid {
			c.JSON(400, gin.H{"error": "Неизвестный тип копии или персонаж"})
			return
		}

		var expected int64
		var data []byte
		characters := map[string]bool{}
		if key.Scope != "self" {
			characters[key.Scope] = true
		}
		switch c.Request.Method {
		case http.MethodPut:
			limit := privateCopyLimit
			if key.Kind == "lab" {
				limit = privateLabLimit
			}
			raw, readErr := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, int64(limit+1024)))
			var envelope struct{ Document json.RawMessage }
			var tooLarge *http.MaxBytesError
			if errors.As(readErr, &tooLarge) {
				c.JSON(413, gin.H{"error": "Копия слишком большая"})
				return
			}
			if readErr != nil || c.ContentType() != "application/json" || json.Unmarshal(raw, &envelope) != nil {
				c.JSON(400, gin.H{"error": "Ожидается копия в формате JSON"})
				return
			}
			if len(envelope.Document) > limit {
				c.JSON(413, gin.H{"error": "Копия слишком большая"})
				return
			}
			var ok bool
			expected, ok = key.validateCopy(raw, characters)
			if !ok {
				c.JSON(400, gin.H{"error": "Данные копии повреждены или несовместимы"})
				return
			}
			data = envelope.Document
		case http.MethodDelete:
			raw := c.Query("revision")
			expected, err = strconv.ParseInt(raw, 10, 64)
			if err != nil || expected < 0 || expected >= maxCopyRevision || strconv.FormatInt(expected, 10) != raw || len(c.QueryArray("revision")) != 1 {
				c.JSON(400, gin.H{"error": "Укажите текущую версию копии"})
				return
			}
		}
		var response privateCopyResponse
		err = db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
			return key.access(tx, c.Request.Method, expected, data, characters, &response)
		})
		switch {
		case err == nil:
			c.JSON(200, response)
		case errors.Is(err, gorm.ErrRecordNotFound):
			c.JSON(404, gin.H{"error": "Персонаж недоступен в этом аккаунте"})
		case errors.Is(err, errCopyConflict):
			c.JSON(409, gin.H{"error": "Копия изменилась в другом окне. Обновите её перед повторной попыткой."})
		case errors.Is(err, errCopyQuota):
			c.JSON(413, gin.H{"error": "Общий объём копий превышает 50 МБ. Удалите ненужные копии."})
		default:
			c.JSON(500, gin.H{"error": "Не удалось выполнить операцию с личной копией"})
		}
	}
	path := "/:kind/:scope"
	group.GET(path, handle)
	group.PUT(path, NewFixedWindowRateLimiter(60, time.Minute).Handler(), handle)
	group.DELETE(path, handle)
}

func (key privateCopyKey) access(tx *gorm.DB, method string, expected int64, data []byte, characters map[string]bool, out *privateCopyResponse) error {
	if method != http.MethodGet {
		// Serialize even the first write and writes to different scopes of this
		// owner. A row lock on the copy alone would race with the account quota.
		var user User
		if err := tx.Raw("SELECT id FROM users WHERE id=? FOR NO KEY UPDATE", key.Owner).Take(&user).Error; err != nil {
			return err
		}
	}
	if len(characters) > 0 {
		ids := make([]string, 0, len(characters))
		for id := range characters {
			ids = append(ids, id)
		}
		var owned []string
		if err := tx.Raw("SELECT id FROM characters_v3 WHERE user_id=? AND id IN ? AND deleted_at IS NULL ORDER BY id FOR SHARE", key.Owner, ids).Scan(&owned).Error; err != nil {
			return err
		}
		if len(owned) != len(ids) {
			return gorm.ErrRecordNotFound
		}
	}
	if method == http.MethodGet {
		var row struct {
			Revision  int64
			Document  *string
			UpdatedAt *time.Time
		}
		if err := tx.Raw(`SELECT revision, document::text AS document,
		 CASE WHEN document IS NOT NULL THEN updated_at END AS updated_at
		 FROM private_copies WHERE owner_id=? AND kind=? AND scope=?`, key.Owner, key.Kind, key.Scope).Scan(&row).Error; err != nil {
			return err
		}
		out.Revision, out.UpdatedAt = row.Revision, row.UpdatedAt
		if row.Document != nil {
			out.Document = json.RawMessage(*row.Document)
		}
		return nil
	}
	var current int64
	if err := tx.Raw("SELECT revision FROM private_copies WHERE owner_id=? AND kind=? AND scope=?", key.Owner, key.Kind, key.Scope).Scan(&current).Error; err != nil {
		return err
	}
	if current != expected {
		return errCopyConflict
	}
	var document any
	if method == http.MethodPut {
		document = string(data)
		var used int64
		if err := tx.Raw(`SELECT octet_length(?::jsonb::text)+coalesce(sum(octet_length(p.document::text)),0)
		 FROM private_copies p WHERE p.owner_id=? AND (p.kind,p.scope)<>(?,?) AND p.document IS NOT NULL
		 AND (p.character_id IS NULL OR EXISTS (SELECT 1 FROM characters_v3 c
		    WHERE c.id=p.character_id AND c.user_id=p.owner_id AND c.deleted_at IS NULL))`, document, key.Owner, key.Kind, key.Scope).Scan(&used).Error; err != nil {
			return err
		}
		if used > privateAccountLimit {
			return errCopyQuota
		}
	}
	// Do not remove the revision on delete. A client with a pre-delete
	// revision, including 0, cannot silently recreate a discarded document.
	return tx.Raw(`INSERT INTO private_copies(owner_id,kind,scope,revision,document)
	    VALUES(?,?,?,?,?::jsonb) ON CONFLICT(owner_id,kind,scope) DO UPDATE
	    SET revision=excluded.revision,document=excluded.document,updated_at=clock_timestamp()
	    RETURNING revision, CASE WHEN document IS NOT NULL THEN updated_at END AS updated_at`,
		key.Owner, key.Kind, key.Scope, current+1, document).Scan(out).Error
}

type copyMap = map[string]any

func copyObject(value any) copyMap { m, _ := value.(copyMap); return m }
func copyText(value any) string    { s, _ := value.(string); return s }
func copyArray(value any) []any    { a, _ := value.([]any); return a }
func copyName(value any) bool {
	name := copyText(value)
	return strings.TrimSpace(name) != "" && utf8.RuneCountInString(name) <= 100
}

var copyRefID = regexp.MustCompile("^[a-zA-Z0-9][a-zA-Z0-9_:.-]{0,255}$")
var copyHandoutID = regexp.MustCompile("^[a-zA-Z0-9-]{1,64}$")
var copySection = regexp.MustCompile("^(cards|handouts|monsters|effects|passives|actions|spells|feats|backgrounds|races|classes|resources|variables|concepts)$")

// Keep in sync with workspaceData.filterQuery. A saved search must not turn
// into a copy of the complete URL (invite tokens, selected entities, etc.).
func copyQuery(kind string, value any) bool {
	query, ok := value.(string)
	if !ok || len(query) > 16384 {
		return false
	}
	params, err := url.ParseQuery(query)
	if err != nil {
		return false
	}
	allowed := "type q status tag rarity effect referenceState referenceType referenceId referenceLevel properties template slot armor resource sort view spellLevel spellClass spellSubclass spellSchool concentration ritual featCategory repeatable featAbility backgroundAbility backgroundSkill narrative actionType actionMode technical raceKind raceSize classKind hitDie variableType"
	if kind == "monsters" {
		allowed = "q tag status"
	}
	if kind == "handouts" {
		allowed = "q format visibility source view"
	}
	keys := strings.Fields(allowed)
	for k, v := range params {
		if !slices.Contains(keys, k) || (k == "type" && (len(v) != 1 || v[0] != kind)) {
			return false
		}
	}
	return true
}

func copyReferences(input any) bool {
	rows := copyArray(input)
	if rows == nil {
		return false
	}
	seen := map[string]bool{}
	for _, v := range rows {
		ref := copyObject(v)
		kind, id := copyText(ref["kind"]), copyText(ref["id"])
		key := kind + ":" + id
		if len(ref) != 2 || !copySection.MatchString(kind) || !copyRefID.MatchString(id) || seen[key] {
			return false
		}
		seen[key] = true
	}
	return true
}

func validLibraryCopy(doc copyMap) bool {
	if len(doc) != 3 || !copyReferences(doc["favorites"]) {
		return false
	}
	for _, field := range []string{"collections", "filters"} {
		rows := copyArray(doc[field])
		if rows == nil {
			return false
		}
		ids := map[string]bool{}
		for _, v := range rows {
			row := copyObject(v)
			id := copyText(row["id"])
			if ids[id] || !copyRefID.MatchString(id) || !copyName(row["name"]) {
				return false
			}
			ids[id] = true
			if field == "filters" {
				kind := copyText(row["kind"])
				if len(row) != 4 || !copySection.MatchString(kind) || !copyQuery(kind, row["query"]) {
					return false
				}
			} else if len(row) != 3 || !copyReferences(row["entries"]) {
				return false
			}
		}
	}
	return true
}

func validHandoutCopy(doc copyMap) bool {
	sets := copyArray(doc["sets"])
	if len(doc) != 1 || sets == nil {
		return false
	}
	ids, names := map[string]bool{}, map[string]bool{}
	for _, v := range sets {
		row := copyObject(v)
		id, name := copyText(row["id"]), strings.ToLower(strings.TrimSpace(copyText(row["name"])))
		items := copyArray(row["items"])
		if len(row) != 3 || !copyHandoutID.MatchString(id) || ids[id] || names[name] || !copyName(row["name"]) || len(items) == 0 {
			return false
		}
		ids[id], names[name] = true, true
		seen := map[string]bool{}
		for _, item := range items {
			ref := copyObject(item)
			id := copyText(ref["id"])
			n, _ := ref["copies"].(json.Number)
			count, err := n.Int64()
			if len(ref) != 2 || !copyHandoutID.MatchString(id) || seen[id] || err != nil || count < 1 || count > 50 {
				return false
			}
			seen[id] = true
		}
	}
	return true
}

func validSheetCopy(doc copyMap) bool {
	layout, favorites := copyObject(doc["layout"]), copyArray(doc["favorites"])
	if len(doc) != 2 || layout == nil || favorites == nil {
		return false
	}
	groups := map[string][]string{
		"columns": {"stats", "controls", "gear"}, "stats": {"abilities", "skills", "senses", "conditions"},
		"controls": {"actions", "spells"}, "gear": {"inventory", "features"}, "tabs": {"combat", "stats", "spells", "inventory", "features"},
	}
	for group, v := range layout {
		keys, rows := groups[group], copyArray(v)
		if keys == nil || rows == nil || len(rows) > len(keys) {
			return false
		}
		seen := map[string]bool{}
		for _, entry := range rows {
			key := copyText(entry)
			if seen[key] || !slices.Contains(keys, key) {
				return false
			}
			seen[key] = true
		}
	}
	seen := map[string]bool{}
	for _, v := range favorites {
		s := copyText(v)
		group, id, _ := strings.Cut(s, ":")
		if !slices.Contains([]string{"basic", "class", "race", "spell", "item"}, group) || strings.TrimSpace(id) == "" || len(s) > 1024 || seen[s] {
			return false
		}
		seen[s] = true
	}
	return true
}

// An isolated scene is a private snapshot, never a request to execute an
// action or update an authoritative sheet. Only real user-controlled sheets
// belong in characters. Monsters and summons remain inside world.actors.
func (key privateCopyKey) validLabCopy(doc copyMap, characters map[string]bool) bool {
	validScene := func(value any) bool {
		scene := copyObject(value)
		turn, rows := copyObject(scene["turnState"]), copyObject(scene["characters"])
		state := copyObject(turn["solo_combat_v1"])
		world := copyObject(state["world"])
		actors, tokens := copyObject(world["actors"]), copyObject(state["tokens"])
		encounter := copyObject(world["scene"])
		order, initiative := copyArray(encounter["initiative"]), copyArray(state["initiative"])
		if len(scene) != 3 || scene["version"] != json.Number("1") || len(turn) != 1 || state["schemaVersion"] != json.Number("1") ||
			state["characterId"] != key.Scope || len(rows) == 0 || len(rows) > 128 || rows[key.Scope] == nil ||
			copyArray(state["catalogActions"]) == nil || tokens == nil || encounter["mode"] != "encounter" || len(order) == 0 || len(order) != len(initiative) {
			return false
		}
		for i, actor := range order {
			id := copyText(actor)
			if id == "" || actors[id] == nil || copyObject(initiative[i])["actorId"] != id {
				return false
			}
		}
		controlled := copyArray(state["controlledCharacterIds"])
		if len(controlled) == 0 {
			controlled = []any{key.Scope}
		}
		if len(controlled) != len(rows) {
			return false
		}
		seen := map[string]bool{}
		for _, v := range controlled {
			id := copyText(v)
			row := copyObject(rows[id])
			parsed, err := uuid.Parse(id)
			if err != nil || parsed.String() != id || seen[id] || row["id"] != id || row["user_id"] != key.Owner.String() ||
				row["access_mode"] != "owner" || row["character_type"] == "dungeon_crawl" || row["current_encounter_id"] != nil ||
				copyObject(actors[id]) == nil || copyObject(tokens[id])["actorId"] != id {
				return false
			}
			for _, field := range []string{"user", "group", "notes", "description", "group_id"} {
				if _, exists := row[field]; exists {
					return false
				}
			}
			seen[id], characters[id] = true, true
		}
		return true
	}
	copies := copyObject(doc["snapshots"])
	if len(doc) != 3 || doc["version"] != json.Number("1") || copies == nil || !validScene(doc["scene"]) {
		return false
	}
	for k, v := range copies {
		switch k {
		case "start", "previous":
			if !validScene(v) {
				return false
			}
		case "action":
			record := copyObject(v)
			command := copyObject(record["command"])
			intent := copyObject(command["intent"])
			if len(record) != 2 || !validScene(record["scene"]) || !slices.Contains([]string{"action", "approach_action", "familiar_touch"}, copyText(intent["type"])) {
				return false
			}
			if copyObject(copyObject(record["scene"])["characters"])[copyText(intent["actorId"])] == nil {
				return false
			}
			for field, item := range command {
				if field != "intent" && (field != "scenarioObjects" || copyArray(item) == nil) {
					return false
				}
			}
		default:
			return false
		}
	}
	return true
}

func (key privateCopyKey) validateCopy(raw []byte, characters map[string]bool) (int64, bool) {
	if !utf8.Valid(raw) || !json.Valid(raw) || !boundedCopyStructure(raw) {
		return 0, false
	}
	input, err := decodeUniqueJSON(raw)
	body, _ := input.(copyMap)
	version, ok := body["revision"].(json.Number)
	doc, _ := body["document"].(copyMap)
	if err != nil || !ok || len(body) != 2 || doc == nil || !safeCopyValue(doc) {
		return 0, false
	}
	revision, err := version.Int64()
	if err != nil || revision < 0 || revision >= maxCopyRevision {
		return 0, false
	}
	switch key.Kind {
	case "library":
		return revision, validLibraryCopy(doc)
	case "handouts":
		return revision, validHandoutCopy(doc)
	case "sheet":
		return revision, validSheetCopy(doc)
	case "lab":
		return revision, key.validLabCopy(doc, characters)
	}
	return 0, false
}

// Bound allocations before building a tree. A lab image may be several MB
// long but an equally sized array of empty objects is not a valid scene.
func boundedCopyStructure(raw []byte) bool {
	depth, entries := 0, 0
	for i := 0; i < len(raw); i++ {
		switch raw[i] {
		case '"':
			for i++; i < len(raw) && raw[i] != '"'; i++ {
				if raw[i] == '\\' {
					i++
				}
			}
		case '[', '{':
			depth++
			entries++
		case ']', '}':
			depth--
		case ',':
			entries++
		}
		if depth > 96 || entries > 500000 {
			return false
		}
	}
	return true
}

func safeCopyValue(v any) bool {
	switch item := v.(type) {
	case copyMap:
		for k, child := range item {
			switch strings.ToLower(strings.ReplaceAll(strings.ReplaceAll(k, "_", ""), "-", "")) {
			case "prototype", "constructor", "token", "authtoken", "accesstoken", "refreshtoken", "invitetoken", "password", "passwordhash",
				"secret", "clientsecret", "apikey", "authorization", "cookie", "sessionid", "email":
				return false
			}
			if k == "__proto__" || strings.ContainsRune(k, 0) || !safeCopyValue(child) {
				return false
			}
		}
	case []any:
		for _, child := range item {
			if !safeCopyValue(child) {
				return false
			}
		}
	case string:
		return !strings.ContainsRune(item, 0)
	case json.Number:
		_, err := item.Float64()
		return err == nil && len(item) <= 128
	}
	return true
}
