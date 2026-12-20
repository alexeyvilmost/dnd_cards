package main

import (
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// Compact projections only. The home page never downloads inventories, combat
// snapshots, character sheets or private handout documents.
type navigationRow struct {
	Kind      string     `json:"kind"`
	ID        string     `json:"id"`
	Name      string     `json:"name"`
	UpdatedAt *time.Time `json:"updated_at,omitempty"`
}

func navigationPersonal(db *gorm.DB, user uuid.UUID) *gorm.DB {
	heroes := db.Model(&CharacterV3{}).
		Select("CASE WHEN current_encounter_id IS NULL THEN 'character' ELSE 'encounter' END AS kind, id::text AS id, name, updated_at").
		Where("user_id = ? AND character_type <> 'dungeon_crawl'", user)
	runs := db.Model(&RoguelikeRun{}).
		Select("CASE WHEN roguelike_runs.phase = ? THEN 'battle' ELSE 'camp' END AS kind, roguelike_runs.id::text AS id, hero.name, roguelike_runs.updated_at", RoguelikePhaseCombat).
		Joins("JOIN characters_v3 hero ON hero.id = roguelike_runs.character_id AND hero.user_id = roguelike_runs.user_id AND hero.deleted_at IS NULL").
		Where("roguelike_runs.user_id = ? AND roguelike_runs.status = ?", user, RoguelikeStatusActive)
	return db.Raw("? UNION ALL ?", heroes, runs)
}

func registerNavigationRoutes(api *gin.RouterGroup, auth *AuthService, db *gorm.DB) {
	group := api.Group("/navigation", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		c.Header("Vary", "Authorization")
		c.Next()
	})
	group.GET("/recent", StrictAuthMiddleware(auth), func(c *gin.Context) {
		user, ok := requireCharacterV3UserID(c)
		if !ok {
			return
		}
		rows := []navigationRow{}
		// Leave room for both current fights and recently edited sheets.
		q := db.Table("(?) AS personal", navigationPersonal(db.WithContext(c.Request.Context()), user)).
			Select("*, row_number() OVER (PARTITION BY kind ORDER BY updated_at DESC,id) AS position")
		if err := db.WithContext(c.Request.Context()).Table("(?) AS ranked", q).Where("position <= 6").Order("updated_at DESC, id").Scan(&rows).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Не удалось загрузить последние игры"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"results": rows})
	})
	// Keep names and private search terms out of URLs and access logs.
	group.POST("/search", OptionalAuthMiddleware(auth), JSONBodyLimitMiddleware(2048), func(c *gin.Context) {
		var input struct {
			Query string `json:"query"`
		}
		if c.ShouldBindJSON(&input) != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Проверьте поисковый запрос"})
			return
		}
		term := strings.TrimSpace(input.Query)
		if n := utf8.RuneCountInString(term); n < 2 || n > 100 || strings.ContainsRune(term, 0) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Введите от 2 до 100 символов"})
			return
		}
		conn := db.WithContext(c.Request.Context())
		visible := itemLibraryQuery(conn, c).Select("cards.id::text")
		catalog := conn.Table("entity_reference_nodes").
			Select("entity_type AS kind, entity_id AS id, name").
			Where("entity_type <> 'card' OR entity_id IN (?)", visible)
		handouts := visibleHandouts(conn, c).Select("'handout' AS kind, id::text AS id, name")
		sources := conn.Raw("? UNION ALL ?", catalog, handouts)
		if user, err := GetCurrentUserID(c); err == nil && user != uuid.Nil {
			sources = conn.Raw("? UNION ALL SELECT kind,id,name FROM (?) AS personal", sources, navigationPersonal(conn, user))
		}
		// Match literal substrings (including % and _) even in C-locale clusters.
		normalized := strings.ReplaceAll(strings.ToLower(term), "ё", "е")
		names := conn.Table("(?) AS sources", sources).
			Select(`*, replace(lower(name COLLATE "und-x-icu"), 'ё','е') AS folded`)
		hits := conn.Table("(?) AS names", names).
			Select("kind,id,name,folded,(folded = ?) AS exact, strpos(folded, ?) AS pos", normalized, normalized)
		rows := []navigationRow{}
		if err := conn.Table("(?) AS hits", hits).Where("pos > 0").
			Order("exact DESC, pos, length(folded), folded, kind, id").Limit(24).Scan(&rows).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Поиск временно недоступен"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"results": rows})
	})
}
