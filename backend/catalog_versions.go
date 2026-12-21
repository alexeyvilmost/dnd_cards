package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// Scope the editor identity to the same transaction as the catalog change.
// Older clients, smoke tests and offline migrations can still write directly.
func catalogChange(c *gin.Context, db *gorm.DB, change func(*gorm.DB) error) error {
	actor, err := GetCurrentUserID(c)
	if err != nil {
		return change(db)
	}
	return db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT set_config('boh.catalog_actor', ?, true)", actor.String()).Error; err != nil {
			return err
		}
		return change(tx)
	})
}

func createCatalogEntity(c *gin.Context, db *gorm.DB, entity any) error {
	return catalogChange(c, db, func(tx *gorm.DB) error { return contentEntityWrite(tx).Create(entity).Error })
}
func saveCatalogEntity(c *gin.Context, db *gorm.DB, entity any) error {
	return catalogChange(c, db, func(tx *gorm.DB) error {
		return contentEntityWrite(tx).Save(entity).Error
	})
}

type catalogVersion struct {
	VersionID        int64           `json:"version_id,string"`
	Revision         int64           `json:"revision"`
	Kind             string          `json:"kind"`
	RestoredRevision int64           `json:"restored_revision,omitempty"`
	ChangedFields    json.RawMessage `gorm:"type:jsonb" json:"changed_fields"`
	CreatedAt        time.Time       `json:"created_at"`
	Editor           string          `json:"editor"`
}

type catalogVersionContext struct {
	EntityType, EntityID, Table, Column string
	Actor                               uuid.UUID
	Admin                               bool
	Head                                struct {
		VersionID, Revision, RestoredFrom int64
		Generation                        uuid.UUID
		Snapshot                          string
	}
}

type catalogVersionFailure struct {
	status  int
	message string
}

func (failure catalogVersionFailure) Error() string { return failure.message }

func registerCatalogVersionRoutes(api *gin.RouterGroup, auth *AuthService, db *gorm.DB) {
	path := "/catalog-versions/:entityType/:id"
	route := func(lock string, handle func(*catalogVersionContext, *gorm.DB, *gin.Context) (any, error)) gin.HandlerFunc {
		return func(c *gin.Context) {
			c.Header("Cache-Control", "private, no-store")
			c.Writer.Header().Add("Vary", "Authorization")
			var result any
			err := db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
				actor, err := GetCurrentUserID(c)
				if err != nil {
					return catalogVersionFailure{401, "Требуется авторизация"}
				}
				ctx := catalogVersionContext{EntityType: c.Param("entityType"), EntityID: c.Param("id"), Actor: actor, Admin: canManageEntityTags(c)}
				if err := ctx.load(tx, lock); err != nil {
					return err
				}
				result, err = handle(&ctx, tx, c)
				return err
			})
			if err != nil {
				var denied catalogVersionFailure
				switch {
				case errors.As(err, &denied):
					c.JSON(denied.status, gin.H{"error": denied.message})
				case errors.Is(err, gorm.ErrRecordNotFound):
					c.JSON(404, gin.H{"error": "Версия или сущность недоступна"})
				default:
					c.JSON(500, gin.H{"error": "Не удалось выполнить операцию с историей версий"})
				}
				return
			}
			c.JSON(http.StatusOK, result)
		}
	}
	access := ContentReviewMutation(auth, db)
	api.GET(path, access, route("SHARE", (*catalogVersionContext).list))
	api.GET(path+"/:version", access, route("SHARE", (*catalogVersionContext).detail))
	api.POST(path+"/:version/restore", RequestBodyLimitMiddleware(1024), access, route("UPDATE", (*catalogVersionContext).restore))
}

func (v *catalogVersionContext) load(tx *gorm.DB, lock string) error {
	v.Table = contentReviewTables[v.EntityType]
	v.Column = "id"
	author, live := "author", " AND deleted_at IS NULL"
	if v.EntityType == "passive" {
		v.Column, author, live = "key", "''", ""
	} else if id, err := uuid.Parse(v.EntityID); err != nil || id.String() != v.EntityID {
		return gorm.ErrRecordNotFound
	}
	if v.Table == "" {
		return gorm.ErrRecordNotFound
	}
	// Recheck author under the live row lock. History before a transfer of
	// ownership (or reuse of a key) belongs to a different generation.
	var row struct{ Author string }
	if err := tx.Raw("SELECT "+author+" AS author FROM "+v.Table+" WHERE "+v.Column+"=?"+live+" FOR "+lock, v.EntityID).Take(&row).Error; err != nil {
		return err
	}
	if !v.Admin && (v.EntityType == "passive" || row.Author != v.Actor.String()) {
		return catalogVersionFailure{403, "Доступ к истории есть только у автора и администратора"}
	}
	return tx.Raw(`SELECT version_id, revision,generation,restored_from,snapshot::text FROM catalog_versions
 WHERE entity_type=? AND entity_id=? ORDER BY version_id DESC LIMIT 1`, v.EntityType, v.EntityID).Scan(&v.Head).Error
}

const catalogMetadata = `SELECT v.version_id,v.revision,v.kind,v.created_at,
 coalesce(origin.revision,0) AS restored_revision,to_jsonb(v.changed_fields) AS changed_fields,
 CASE WHEN v.actor_id=? THEN 'self' WHEN v.actor_id IS NOT NULL THEN 'other' ELSE 'system' END AS editor
 FROM catalog_versions v LEFT JOIN catalog_versions origin ON origin.version_id=v.restored_from AND origin.generation=v.generation
 WHERE v.entity_type=? AND v.entity_id=? AND v.generation=?`

func (v *catalogVersionContext) list(tx *gorm.DB, c *gin.Context) (any, error) {
	const pageSize = 25
	rows := []catalogVersion{}
	before, err := strconv.ParseInt(c.DefaultQuery("before", "0"), 10, 64)
	if err != nil || before < 0 {
		return nil, catalogVersionFailure{400, "Некорректная граница страницы"}
	}
	if v.Head.VersionID > 0 {
		if err := tx.Raw(catalogMetadata+` AND (?::bigint=0 OR v.revision<?) ORDER BY v.revision DESC LIMIT ?`,
			v.Actor, v.EntityType, v.EntityID, v.Head.Generation, before, before, pageSize+1).Scan(&rows).Error; err != nil {
			return nil, err
		}
	}
	more := len(rows) > pageSize
	if more {
		rows = rows[:pageSize]
	}
	return gin.H{"versions": rows, "has_more": more, "head": strconv.FormatInt(v.Head.VersionID, 10)}, nil
}

func (v *catalogVersionContext) snapshot(tx *gorm.DB, c *gin.Context) (int64, string, error) {
	id, err := strconv.ParseInt(c.Param("version"), 10, 64)
	if err != nil || id < 1 || v.Head.VersionID == 0 {
		return 0, "", gorm.ErrRecordNotFound
	}
	var row struct{ Snapshot string }
	err = tx.Raw(`SELECT snapshot::text FROM catalog_versions WHERE version_id=? AND entity_type=? AND entity_id=?
  AND generation=? AND kind<>'delete'`, id, v.EntityType, v.EntityID, v.Head.Generation).Take(&row).Error
	return id, row.Snapshot, err
}
func (v *catalogVersionContext) detail(tx *gorm.DB, c *gin.Context) (any, error) {
	_, snapshot, err := v.snapshot(tx, c)
	if err != nil {
		return nil, err
	}
	return gin.H{"head": strconv.FormatInt(v.Head.VersionID, 10), "snapshot": json.RawMessage(snapshot)}, nil
}

var catalogField = regexp.MustCompile("^[a-z][a-z0-9_]*$")

func (v *catalogVersionContext) restore(tx *gorm.DB, c *gin.Context) (any, error) {
	var request struct {
		Expected int64 `json:"expected_head,string"`
	}
	decoder := json.NewDecoder(c.Request.Body)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&request) != nil || requireJSONEOF(decoder) != nil || request.Expected <= 0 {
		return nil, catalogVersionFailure{400, "Укажите текущую версию для восстановления"}
	}
	target, snapshot, err := v.snapshot(tx, c)
	if err != nil {
		return nil, err
	}
	conflict := catalogVersionFailure{409, "Запись изменилась. Обновите историю и сравните версии заново."}
	if v.Head.VersionID != request.Expected {
		// A repeated request after a lost response must not create another version.
		if v.Head.RestoredFrom == target {
			var retry bool
			if err := tx.Raw("SELECT EXISTS(SELECT 1 FROM catalog_versions WHERE version_id=? AND generation=? AND revision=?)",
				request.Expected, v.Head.Generation, v.Head.Revision-1).Scan(&retry).Error; err != nil {
				return nil, err
			}
			if retry {
				return gin.H{"revision": v.Head.Revision, "replayed": true}, nil
			}
		}
		return nil, conflict
	}
	if target == v.Head.VersionID || v.Head.Snapshot == snapshot {
		return nil, catalogVersionFailure{409, "Эта версия уже совпадает с текущей"}
	}
	// Reuse the database projection. Never turn request keys or historical extra
	// columns into an UPDATE. Reject older shapes instead of resetting new fields.
	var shape struct {
		Matches bool
		Fields  string
	}
	if err = tx.Raw(`SELECT catalog_version_content(?,to_jsonb(e))=?::jsonb
   AND catalog_version_content(?,?::jsonb)=?::jsonb
   AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(?::jsonb) keys(k))=
       (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(?::jsonb) keys(k)) AS matches,
   (SELECT string_agg(k,',' ORDER BY k) FROM jsonb_object_keys(?::jsonb) keys(k)) AS fields
   FROM `+v.Table+" e WHERE e."+v.Column+"=?", v.EntityType, v.Head.Snapshot, v.EntityType, snapshot, snapshot,
		v.Head.Snapshot, snapshot, snapshot, v.EntityID).Take(&shape).Error; err != nil {
		return nil, err
	}
	if !shape.Matches || shape.Fields == "" {
		return nil, catalogVersionFailure{409, "Формат записи изменился. Восстановление этой версии недоступно."}
	}
	if err = v.validateRestore(tx, snapshot); err != nil {
		return nil, err
	}
	columns := strings.Split(shape.Fields, ",")
	assignments := make([]string, 0, len(columns)+1)
	for _, key := range columns {
		if !catalogField.MatchString(key) {
			return nil, conflict
		}
		assignments = append(assignments, `"`+key+`" = prior."`+key+`"`)
	}
	stamp := "updated_at=clock_timestamp()"
	if v.EntityType == "passive" {
		stamp = "version=e.version+1"
	}
	assignments = append(assignments, stamp)
	if err = tx.Exec("SELECT set_config('boh.catalog_actor',?,true),set_config('boh.catalog_restore',?,true)",
		v.Actor.String(), strconv.FormatInt(target, 10)).Error; err != nil {
		return nil, err
	}
	// PostgreSQL round-trips nullable fields, arrays and exact numeric values.
	// The normal review and relationship triggers run on the original table.
	result := tx.Exec("UPDATE "+v.Table+" e SET "+strings.Join(assignments, ",")+
		" FROM jsonb_populate_record(NULL::"+v.Table+",?::jsonb) prior WHERE e."+v.Column+"=?", snapshot, v.EntityID)
	if result.Error != nil || result.RowsAffected != 1 {
		return nil, catalogVersionFailure{409, "Эта версия больше не проходит проверку каталога. Изменения отменены."}
	}
	var recorded bool
	if err = tx.Raw(`SELECT EXISTS(SELECT 1 FROM catalog_versions WHERE generation=? AND revision=? AND
  entity_type=? AND entity_id=? AND kind='restore' AND restored_from=? AND snapshot=?::jsonb)`,
		v.Head.Generation, v.Head.Revision+1, v.EntityType, v.EntityID, target, snapshot).Scan(&recorded).Error; err != nil {
		return nil, err
	}
	if !recorded {
		return nil, conflict
	}
	return gin.H{"revision": v.Head.Revision + 1, "replayed": false}, nil
}

func (v *catalogVersionContext) validateRestore(tx *gorm.DB, snapshot string) error {
	invalid := catalogVersionFailure{422, "Восстановление недоступно. Проверьте связанные сущности и параметры выбранной версии."}
	// Existing unrelated legacy references must not block a wording change.
	// Compare through the same extractor and resolver as the catalog editor.
	var broken bool
	if err := tx.Raw(`WITH additions AS (
  SELECT target_type,target_key FROM entity_reference_extract(?,?::jsonb)
  EXCEPT SELECT target_type,target_key FROM entity_reference_extract(?,?::jsonb)
 )
 SELECT EXISTS(SELECT 1 FROM additions x WHERE x.target_type<>'*' AND left(x.target_type,1)<>'$'
  AND NOT EXISTS(SELECT 1 FROM entity_reference_targets(x.target_type,x.target_key)))`,
		v.EntityType, snapshot, v.EntityType, v.Head.Snapshot).Scan(&broken).Error; err != nil {
		return err
	}
	if broken {
		return invalid
	}
	switch v.EntityType {
	case "class":
		var class UpdateClassRequest
		if json.Unmarshal([]byte(snapshot), &class) != nil || validateClassEquipmentCardReferences(tx, class.EquipmentOptions) != nil {
			return invalid
		}
	case "monster":
		var req MonsterUpsertRequest
		if json.Unmarshal([]byte(snapshot), &req) != nil {
			return invalid
		}
		var current struct{ Slug string }
		if err := tx.Table(v.Table).Select("slug").Where("id=?", v.EntityID).Take(&current).Error; err != nil {
			return err
		}
		req.Slug = current.Slug
		normalizeMonsterRequest(&req)
		if monsterRequestIssue(req) != "" {
			return invalid
		}
		if issue, err := NewMonsterController(tx).referenceIssue(req); err != nil || issue != "" {
			return invalid
		}
	case "card":
		var item struct {
			Effects *CardEffects `json:"effects"`
		}
		if json.Unmarshal([]byte(snapshot), &item) != nil || (item.Effects != nil && ValidateEffects(item.Effects) != nil) {
			return invalid
		}
	case "spell":
		var spell struct {
			Level int `json:"level"`
		}
		if json.Unmarshal([]byte(snapshot), &spell) != nil || spell.Level < 0 || spell.Level > 12 {
			return invalid
		}
	}
	return nil
}
