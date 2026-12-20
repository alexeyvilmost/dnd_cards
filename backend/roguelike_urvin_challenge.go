package main

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base32"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// U1 is a public recipe for playing a route, not a reference to a run or
// credentials. Indices address only the ordered public presets and auras.
// The fingerprint refuses stale recipes, even after catalog reordering.
// No combat or skill-check entropy is derived from this recipe.
var urvinCodeEncoding = base32.StdEncoding.WithPadding(base32.NoPadding)

const (
	urvinCodePrefix      = "U1-"
	urvinCodeHeader      = 10
	urvinCodeFingerprint = 12
)

func decodeUrvinCode(code string) []byte {
	if !strings.HasPrefix(code, urvinCodePrefix) || len(code) > 64 {
		return nil
	}
	s := strings.TrimPrefix(code, urvinCodePrefix)
	raw, err := urvinCodeEncoding.DecodeString(s)
	if err != nil || len(raw) < urvinCodeHeader+1+urvinCodeFingerprint || len(raw) > urvinCodeHeader+6+urvinCodeFingerprint || urvinCodeEncoding.EncodeToString(raw) != s {
		return nil
	}
	return raw
}

type urvinChallenge struct {
	Code       string                    `json:"code"`
	AuraID     string                    `json:"aura_id"`
	Difficulty string                    `json:"difficulty"`
	Templates  []RoguelikeTemplateSource `json:"templates"`
}

func urvinMonsterHP(hp int, difficulty string) int {
	switch difficulty {
	case "easy":
		return max(1, (hp*4+2)/5)
	case "hard":
		return max(1, (hp*6+2)/5)
	default:
		return hp
	}
}

func urvinRouteSeed(code string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte("urvin-route-v1:"+code)))
}

func invalidUrvinChallenge() error {
	return roguelikeError(400, "invalid_challenge", "Проверьте код испытания. Для нового испытания нужны разные пресеты, сложность и доступная аура.")
}

func prepareUrvinRequest(tx *gorm.DB, request *CreateRoguelikeRunRequest) error {
	if !request.Challenge && request.ChallengeCode == "" && request.Difficulty == "" {
		return nil
	}
	if request.Mode != urvinMode {
		return roguelikeError(400, "urvin_required", "Испытания и выбор сложности доступны в Урвинском забеге")
	}
	if request.Difficulty != "" && request.Difficulty != "easy" && request.Difficulty != "hard" && request.Difficulty != "standard" {
		return roguelikeError(400, "invalid_difficulty", "Неизвестная сложность")
	}
	if !request.Challenge && request.ChallengeCode == "" {
		return nil
	}
	if request.SourceCharacterID != uuid.Nil || len(request.SourceCharacterIDs) != 0 ||
		(request.ChallengeCode != "" && (request.Challenge || request.AuraID != "" || request.Difficulty != "" || len(request.Templates) != 0)) {
		return roguelikeError(400, "challenge_locked", "В испытании состав, аура и сложность заданы кодом")
	}
	recipe, err := resolveUrvinChallenge(tx, *request)
	if err != nil {
		return err
	}
	request.ChallengeCode, request.AuraID, request.Difficulty, request.Templates = recipe.Code, recipe.AuraID, recipe.Difficulty, recipe.Templates
	return nil
}

func (rc *RoguelikeController) Challenge(c *gin.Context) {
	code := c.Query("code")
	if code == "" {
		writeRoguelikeError(c, invalidUrvinChallenge())
		return
	}
	recipe, err := resolveUrvinChallenge(rc.db.WithContext(c.Request.Context()), CreateRoguelikeRunRequest{ChallengeCode: code})
	if err != nil {
		writeRoguelikeError(c, err)
		return
	}
	c.JSON(200, recipe)
}

func resolveUrvinChallenge(tx *gorm.DB, request CreateRoguelikeRunRequest) (urvinChallenge, error) {
	if request.ChallengeCode != "" {
		request.ChallengeCode = strings.ToUpper(strings.TrimSpace(request.ChallengeCode))
		if decodeUrvinCode(request.ChallengeCode) == nil {
			return urvinChallenge{}, invalidUrvinChallenge()
		}
	} else if len(request.Templates) < 1 || len(request.Templates) > 6 {
		return urvinChallenge{}, invalidUrvinChallenge()
	}
	def, err := loadUrvinDefinition(tx)
	if err != nil {
		return urvinChallenge{}, err
	}
	var presets []CharacterTemplate
	if err = tx.Where("preset_key IS NOT NULL AND preset_key <> ''").Order("id").Find(&presets).Error; err != nil {
		return urvinChallenge{}, err
	}
	// Use a stable, ordered snapshot of catalog inputs. A code is rejected
	// on changes instead of silently running a different initial balance.
	slugSet := map[string]bool{}
	for _, entry := range roguelikeMonsterPool {
		slugSet[entry.Slug] = true
	}
	for _, entry := range def.Encounters {
		for _, monster := range entry.Monsters {
			slugSet[monster.Slug] = true
		}
	}
	var slugs []string
	for slug := range slugSet {
		slugs = append(slugs, slug)
	}
	// Keep media (including legacy data: URLs), audit stamps and review flags
	// out of this comparison. Restoring the same mechanics must restore a code
	// even when PostgreSQL has advanced updated_at on the affected records.
	rules := tx.Omit("CreatedAt", "UpdatedAt", "Support", "ImageURL", "ImageCloudinaryID", "ImageCloudinaryURL", "ImageGenerationPrompt",
		"ImageStorageID", "TokenURL", "TokenStorageID", "Author").Session(&gorm.Session{})
	var monsters []Monster
	if err = rules.Where("slug IN ?", slugs).Order("id").Find(&monsters).Error; err != nil {
		return urvinChallenge{}, err
	}
	foes, err := freezeRoguelikeMonsterCatalog(rules, monsters)
	if err != nil {
		return urvinChallenge{}, err
	}
	cfg, _, err := loadMerchantConfig(tx)
	if err != nil {
		return urvinChallenge{}, err
	}
	hash := sha256.New()
	encoder := json.NewEncoder(hash)
	if err = encoder.Encode([]any{def, roguelikeMonsterPool, roguelikeMixedTemplates, foes, cfg}); err != nil {
		return urvinChallenge{}, err
	}
	for _, tag := range []string{cfg.PoolTag, cfg.StapleTag, cfg.StartingTag} {
		items, err := taggedMerchantItems(rules, tag)
		if err != nil {
			return urvinChallenge{}, err
		}
		if err = encoder.Encode(items); err != nil {
			return urvinChallenge{}, err
		}
	}
	return urvinChallengeWithSources(request, def, presets, hash.Sum(nil), rules)
}

// Compare the starting sheets' direct library references as well as their
// snapshots. A changed class, feat, spell or equipped item otherwise changes
// play even if the preset itself wasn't edited. Use the same typed columns
// and stable order as the canonical catalog reader, with media omitted.
func encodeUrvinLoadouts(tx *gorm.DB, presets []CharacterTemplate, encoder *json.Encoder) error {
	refs := map[string][]string{}
	for _, preset := range presets {
		var hero CharacterV3
		if err := decodeJSONMap(preset.Character, &hero); err != nil {
			return err
		}
		for kind, id := range map[string]*uuid.UUID{"class": hero.ClassID, "race": hero.RaceID, "background": hero.BackgroundID} {
			if id != nil {
				refs[kind] = append(refs[kind], id.String())
			}
		}
		for kind, ids := range map[string]*Properties{"feat": hero.FeatIDs, "action": hero.ActionIDs, "effect": hero.EffectIDs, "spell": hero.SpellIDs, "resource": hero.ResourceIDs} {
			if ids != nil {
				refs[kind] = append(refs[kind], (*ids)...)
			}
		}
		owned, err := roguelikeItemOwnership(hero.Equipment, hero.InventoryItems)
		if err != nil {
			return err
		}
		for id := range owned {
			refs["card"] = append(refs["card"], id)
		}
	}
	refs["card"] = append(refs["card"], roguelikeHealingPotionCard)
	needs := []roguelikeWorkerNeed{{Kind: "variables"}}
	for kind, ids := range refs {
		for _, id := range ids {
			needs = append(needs, roguelikeWorkerNeed{Kind: "entity", EntityType: kind, Reference: id})
		}
	}
	catalog := emptyRoguelikeFrozenCatalog()
	if err := catalog.fulfillBatch(tx, needs); err != nil {
		return err
	}
	basics, err := catalogRows[Action](tx, "type", []string{"basic"})
	if err != nil {
		return err
	}
	return encoder.Encode([]any{catalog, basics})
}

func urvinChallengeRecipe(request CreateRoguelikeRunRequest, def UrvinDefinition, presets []CharacterTemplate, catalog []byte) (urvinChallenge, error) {
	return urvinChallengeWithSources(request, def, presets, catalog, nil)
}

func urvinChallengeWithSources(request CreateRoguelikeRunRequest, def UrvinDefinition, presets []CharacterTemplate, catalog []byte, rules *gorm.DB) (urvinChallenge, error) {
	// v1: random route nonce (8), difficulty (1), aura (1), ordered
	// preset indices (1–6), and a 96-bit catalog/recipe fingerprint.
	const header, fingerprint = urvinCodeHeader, urvinCodeFingerprint
	difficulties := []string{"standard", "easy", "hard"}
	invalid := func() (urvinChallenge, error) { return urvinChallenge{}, invalidUrvinChallenge() }
	if len(presets) > 256 || len(def.Auras) > 256 {
		return invalid()
	}
	var body, expected []byte
	if request.ChallengeCode != "" {
		raw := decodeUrvinCode(request.ChallengeCode)
		if raw == nil {
			return invalid()
		}
		body, expected = raw[:len(raw)-fingerprint], raw[len(raw)-fingerprint:]
	} else {
		if len(request.Templates) < 1 || len(request.Templates) > 6 {
			return invalid()
		}
		body = make([]byte, header)
		if _, err := rand.Read(body[:8]); err != nil {
			return urvinChallenge{}, err
		}
		if request.Difficulty == "" {
			request.Difficulty = "standard"
		}
		for i, d := range difficulties {
			if d == request.Difficulty {
				body[8] = byte(i)
			}
		}
		if difficulties[body[8]] != request.Difficulty {
			return invalid()
		}
		for i, a := range def.Auras {
			if a.ID == request.AuraID {
				body[9] = byte(i)
			}
		}
		if len(def.Auras) == 0 || def.Auras[body[9]].ID != request.AuraID {
			return invalid()
		}
		for _, member := range request.Templates {
			for i, p := range presets {
				if member.TemplateID == p.ID {
					body = append(body, byte(i))
					break
				}
			}
		}
		if len(body) != header+len(request.Templates) {
			return invalid()
		}
	}
	if int(body[8]) >= len(difficulties) || int(body[9]) >= len(def.Auras) {
		return invalid()
	}
	aura := def.Auras[body[9]]
	if limit := auraJourneyData(aura).MaxPartySize; limit > 0 && len(body)-header > limit {
		return invalid()
	}
	recipe := urvinChallenge{AuraID: aura.ID, Difficulty: difficulties[body[8]]}
	seen := map[byte]bool{}
	hash := sha256.New()
	hash.Write(catalog)
	hash.Write(body)
	selected := []CharacterTemplate{}
	for _, index := range body[header:] {
		if int(index) >= len(presets) || seen[index] {
			return invalid()
		}
		seen[index] = true
		preset := presets[index]
		selected = append(selected, preset)
		if err := json.NewEncoder(hash).Encode(preset); err != nil {
			return urvinChallenge{}, err
		}
		recipe.Templates = append(recipe.Templates, RoguelikeTemplateSource{TemplateID: preset.ID, Name: preset.Name})
	}
	if rules != nil {
		if err := encodeUrvinLoadouts(rules, selected, json.NewEncoder(hash)); err != nil {
			return urvinChallenge{}, roguelikeError(409, "challenge_content_unavailable", "В библиотеке изменился стартовый набор персонажа. Проверьте пресет и попробуйте снова.")
		}
	}
	check := hash.Sum(nil)[:fingerprint]
	if expected != nil && !bytes.Equal(expected, check) {
		return urvinChallenge{}, roguelikeError(409, "challenge_mismatch", "Код повреждён или условия испытания изменились. Проверьте код или создайте новое испытание.")
	}
	recipe.Code = urvinCodePrefix + urvinCodeEncoding.EncodeToString(append(body, check...))
	return recipe, nil
}
