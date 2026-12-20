package main

import (
	"encoding/json"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

// Handouts are printable presentation snapshots, never executable rule entities.
type Handout struct {
	ID        uuid.UUID       `gorm:"type:uuid;primaryKey" json:"id"`
	OwnerID   uuid.UUID       `gorm:"type:uuid;index" json:"owner_id"`
	Name      string          `json:"name"`
	Public    bool            `json:"public"`
	Document  json.RawMessage `gorm:"type:jsonb" json:"document"`
	Revision  int64           `json:"revision"`
	CreatedAt time.Time       `json:"created_at"`
	UpdatedAt time.Time       `json:"updated_at"`
	DeletedAt gorm.DeletedAt  `gorm:"index" json:"-"`
}

type handoutBlock struct {
	ID, Heading, Text string
	Kind              string `json:"kind"`
}

func validHandout(raw json.RawMessage) bool {
	if len(raw) == 0 || len(raw) > 1_500_000 {
		return false
	}
	var keys map[string]json.RawMessage
	if json.Unmarshal(raw, &keys) != nil {
		return false
	}
	for _, key := range []string{"frontHeading", "frontFooter", "category", "backName", "backFooter", "imageUrl", "front", "back"} {
		if value, ok := keys[key]; !ok || string(value) == "null" {
			return false
		}
	}
	var doc struct {
		Version      int    `json:"version"`
		Name         string `json:"name"`
		Format       string `json:"format"`
		ImageURL     string `json:"imageUrl"`
		FrontHeading string `json:"frontHeading"`
		FrontFooter  string `json:"frontFooter"`
		Category     string `json:"category"`
		BackName     string `json:"backName"`
		BackFooter   string `json:"backFooter"`
		FrontLabel   string `json:"frontLabel"`
		SizeLabel    string `json:"sizeLabel"`
		BackHeading  string `json:"backHeading"`
		BackNote     string `json:"backNote"`
		Source       *struct {
			Kind string `json:"kind"`
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"source"`
		Front []handoutBlock `json:"front"`
		Back  []handoutBlock `json:"back"`
		Style struct {
			FontSize                                   float64 `json:"fontSize"`
			TitleSize                                  float64 `json:"titleSize"`
			SmallSize                                  float64 `json:"smallSize"`
			SafeMM                                     float64 `json:"safeMm"`
			LineHeight                                 float64 `json:"lineHeight"`
			BlockGap                                   float64 `json:"blockGap"`
			ImageScale                                 float64 `json:"imageScale"`
			Paper, Ink, Edge, Night, Gold, Font, Align string
			BackInk                                    string   `json:"backInk"`
			BackFontSize                               *float64 `json:"backFontSize"`
			BackCategorySize                           *float64 `json:"backCategorySize"`
			BackFooterSize                             *float64 `json:"backFooterSize"`
		} `json:"style"`
	}
	if json.Unmarshal(raw, &doc) != nil || doc.Version != 1 || strings.TrimSpace(doc.Name) == "" || utf8.RuneCountInString(doc.Name) > 300 {
		return false
	}
	if doc.Format != "S" && doc.Format != "M" && doc.Format != "L" {
		return false
	}
	if doc.Source != nil && doc.Source.Kind != "spells" && doc.Source.Kind != "actions" && doc.Source.Kind != "effects" {
		return false
	}
	if doc.Front == nil || doc.Back == nil || len(doc.Front) > 30 || len(doc.Back) > 30 || (doc.Format != "L" && len(doc.Back) > 0) {
		return false
	}
	for _, blocks := range [][]handoutBlock{doc.Front, doc.Back} {
		ids := map[string]bool{}
		for _, b := range blocks {
			if b.Kind != "" && b.Kind != "text" && b.Kind != "summary" && b.Kind != "callout" {
				return false
			}
			if b.ID == "" || ids[b.ID] || len(b.Heading) > 4000 || len(b.Text) > 80000 {
				return false
			}
			ids[b.ID] = true
		}
	}
	s := doc.Style
	if s.BackFontSize != nil && (*s.BackFontSize < 7 || *s.BackFontSize > 18) {
		return false
	}
	for _, size := range []*float64{s.BackCategorySize, s.BackFooterSize} {
		if size != nil && (*size < 5 || *size > 14) {
			return false
		}
	}
	for _, key := range []string{"frontLabel", "sizeLabel", "backHeading", "backNote"} {
		if value, ok := keys[key]; ok && string(value) == "null" {
			return false
		}
	}
	var styleKeys map[string]json.RawMessage
	if json.Unmarshal(keys["style"], &styleKeys) != nil {
		return false
	}
	for _, key := range []string{"backFontSize", "backCategorySize", "backFooterSize"} {
		if value, ok := styleKeys[key]; ok && string(value) == "null" {
			return false
		}
	}
	if _, ok := styleKeys["backInk"]; ok && s.BackInk == "" {
		return false
	}
	if s.FontSize < 7 || s.FontSize > 18 || s.TitleSize < 8 || s.TitleSize > 26 || s.SmallSize < 5 || s.SmallSize > 12 || s.SafeMM < 2 || s.SafeMM > 8 || s.LineHeight < 1 || s.LineHeight > 1.8 || s.BlockGap < 0 || s.BlockGap > 6 || s.ImageScale < 20 || s.ImageScale > 100 {
		return false
	}
	if s.Font != "serif" && s.Font != "sans" && s.Font != "hand" {
		return false
	}
	if s.Align != "left" && s.Align != "center" && s.Align != "justify" {
		return false
	}
	colors := []string{s.Paper, s.Ink, s.Edge, s.Night, s.Gold}
	if s.BackInk != "" {
		colors = append(colors, s.BackInk)
	}
	for _, color := range colors {
		if len(color) != 7 || color[0] != '#' {
			return false
		}
		for _, ch := range color[1:] {
			if !strings.ContainsRune("0123456789abcdefABCDEF", ch) {
				return false
			}
		}
	}
	image := doc.ImageURL
	return image == "" || strings.HasPrefix(image, "https://") || strings.HasPrefix(image, "http://") || (strings.HasPrefix(image, "/") && !strings.HasPrefix(image, "//")) || strings.HasPrefix(image, "data:image/png;base64,") || strings.HasPrefix(image, "data:image/jpeg;base64,") || strings.HasPrefix(image, "data:image/webp;base64,")
}

func visibleHandouts(db *gorm.DB, c *gin.Context) *gorm.DB {
	id, _ := GetCurrentUserID(c)
	return db.Model(&Handout{}).Where("public = true OR owner_id = ?", id)
}

func registerHandoutRoutes(r *gin.Engine, auth *AuthService, db *gorm.DB) {
	g := r.Group("/api/handouts", OptionalAuthMiddleware(auth), JSONBodyLimitMiddleware(2<<20))
	g.Use(func(c *gin.Context) { c.Header("Cache-Control", "no-store"); c.Next() })
	g.GET("", func(c *gin.Context) {
		var rows []Handout
		q := visibleHandouts(db, c)
		visibility := c.Query("visibility")
		if c.Query("mine") == "true" || visibility == "mine" || visibility == "private" {
			id, err := GetCurrentUserID(c)
			if err != nil {
				c.JSON(401, gin.H{"error": "Войдите в аккаунт"})
				return
			}
			q = q.Where("owner_id = ?", id)
		}
		if visibility == "public" {
			q = q.Where("public = true")
		} else if visibility == "private" {
			q = q.Where("public = false")
		} else if visibility != "" && visibility != "all" && visibility != "mine" {
			c.JSON(400, gin.H{"error": "Неизвестный фильтр доступа"})
			return
		}
		if format := c.Query("format"); format != "" {
			if format != "S" && format != "M" && format != "L" {
				c.JSON(400, gin.H{"error": "Неизвестный формат раздатки"})
				return
			}
			q = q.Where("document->>'format' = ?", format)
		}
		if source := c.Query("source"); source != "" {
			if source == "custom" {
				q = q.Where("COALESCE(document->'source'->>'kind', '') = ''")
			} else if source == "spells" || source == "actions" || source == "effects" {
				q = q.Where("document->'source'->>'kind' = ?", source)
			} else {
				c.JSON(400, gin.H{"error": "Неизвестный источник раздатки"})
				return
			}
		}
		if search := strings.TrimSpace(c.Query("search")); search != "" {
			pattern := "%" + search + "%"
			q = q.Where("(name ILIKE ? OR document->>'backName' ILIKE ? OR document->>'category' ILIKE ? OR document->>'backFooter' ILIKE ? OR (document->'front')::text ILIKE ? OR (document->'back')::text ILIKE ?)", pattern, pattern, pattern, pattern, pattern, pattern)
		}
		// Bounded pages; documents are needed for the actual card previews.
		page := parseHandoutPage(c.Query("page"))
		var total int64
		if err := q.Model(&Handout{}).Count(&total).Error; err != nil {
			c.JSON(500, gin.H{"error": "Не удалось загрузить раздатки"})
			return
		}
		if err := q.Order("updated_at DESC, id").Limit(24).Offset((page - 1) * 24).Find(&rows).Error; err != nil {
			c.JSON(500, gin.H{"error": "Не удалось загрузить раздатки"})
			return
		}
		if rows == nil {
			rows = []Handout{}
		}
		c.JSON(200, gin.H{"handouts": rows, "total": total, "page": page})
	})
	g.GET("/:id", func(c *gin.Context) {
		id, err := uuid.Parse(c.Param("id"))
		if err != nil {
			c.JSON(404, gin.H{"error": "Раздатка не найдена"})
			return
		}
		var row Handout
		if err := visibleHandouts(db, c).First(&row, "id = ?", id).Error; err != nil {
			c.JSON(404, gin.H{"error": "Раздатка не найдена или недоступна"})
			return
		}
		c.JSON(200, row)
	})
	type mutation struct {
		Document json.RawMessage `json:"document"`
		Public   bool            `json:"public"`
		Revision int64           `json:"revision"`
	}
	nameOf := func(raw json.RawMessage) string {
		var d struct {
			Name string `json:"name"`
		}
		_ = json.Unmarshal(raw, &d)
		return strings.TrimSpace(d.Name)
	}
	g.POST("", StrictAuthMiddleware(auth), func(c *gin.Context) {
		var req mutation
		if c.ShouldBindJSON(&req) != nil || !validHandout(req.Document) {
			c.JSON(400, gin.H{"error": "Проверьте поля и параметры раздатки"})
			return
		}
		user, _ := GetCurrentUserID(c)
		row := Handout{ID: uuid.New(), OwnerID: user, Name: nameOf(req.Document), Public: req.Public, Document: req.Document, Revision: 1}
		if err := db.Create(&row).Error; err != nil {
			c.JSON(500, gin.H{"error": "Не удалось сохранить раздатку"})
			return
		}
		c.JSON(http.StatusCreated, row)
	})
	g.PUT("/:id", StrictAuthMiddleware(auth), func(c *gin.Context) {
		id, err := uuid.Parse(c.Param("id"))
		if err != nil {
			c.JSON(404, gin.H{"error": "Раздатка не найдена"})
			return
		}
		var req mutation
		if c.ShouldBindJSON(&req) != nil || !validHandout(req.Document) || req.Revision < 1 {
			c.JSON(400, gin.H{"error": "Проверьте поля и параметры раздатки"})
			return
		}
		user, _ := GetCurrentUserID(c)
		result := db.Model(&Handout{}).Where("id = ? AND owner_id = ? AND revision = ?", id, user, req.Revision).Updates(map[string]any{"name": nameOf(req.Document), "document": req.Document, "public": req.Public, "revision": gorm.Expr("revision + 1"), "updated_at": time.Now()})
		if result.Error != nil {
			c.JSON(500, gin.H{"error": "Не удалось сохранить раздатку"})
			return
		}
		if result.RowsAffected == 0 {
			var count int64
			db.Model(&Handout{}).Where("id = ? AND owner_id = ?", id, user).Count(&count)
			if count == 0 {
				c.JSON(404, gin.H{"error": "Раздатка не найдена или доступна только владельцу"})
			} else {
				c.JSON(409, gin.H{"error": "Раздатка изменена в другой вкладке. Скачайте свой JSON перед перезагрузкой."})
			}
			return
		}
		// Return this write's exact revision even if another tab writes immediately after it.
		c.JSON(200, gin.H{"id": id, "owner_id": user, "name": nameOf(req.Document), "document": req.Document, "public": req.Public, "revision": req.Revision + 1})
	})
	g.DELETE("/:id", StrictAuthMiddleware(auth), func(c *gin.Context) {
		id, err := uuid.Parse(c.Param("id"))
		if err != nil {
			c.Status(404)
			return
		}
		user, _ := GetCurrentUserID(c)
		result := db.Where("id = ? AND owner_id = ?", id, user).Delete(&Handout{})
		if result.Error != nil {
			c.JSON(500, gin.H{"error": "Не удалось удалить раздатку"})
			return
		}
		if result.RowsAffected == 0 {
			c.Status(404)
			return
		}
		c.Status(204)
	})
}

func parseHandoutPage(raw string) int {
	var page int
	for _, ch := range raw {
		if ch < '0' || ch > '9' {
			return 1
		}
		page = page*10 + int(ch-'0')
		if page > 100000 {
			return 1
		}
	}
	if page < 1 {
		return 1
	}
	return page
}
