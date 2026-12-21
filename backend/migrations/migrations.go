package migrations

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"log"

	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

// GetAllMigrations возвращает все миграции в порядке выполнения
func GetAllMigrations() []Migration {
	return []Migration{
		{
			Version:     "001_create_image_library",
			Description: "Create image_library table",
			Up:          createImageLibraryTable,
			Down:        dropImageLibraryTable,
		},
		{
			Version:     "002_add_extended_fields",
			Description: "Add extended fields to cards and weapon_templates",
			Up:          addExtendedFields,
			Down:        removeExtendedFields,
		},
		{
			Version:     "003_add_armor_support",
			Description: "Add armor support to weapon_templates table",
			Up:          addArmorSupport,
			Down:        removeArmorSupport,
		},
		{
			Version:     "004_add_is_template_field",
			Description: "Add is_template field to cards table",
			Up:          addIsTemplateField,
			Down:        removeIsTemplateField,
		},
		{
			Version:     "005_remove_weapon_templates_table",
			Description: "Remove weapon_templates table as templates are now handled by cards table",
			Up:          removeWeaponTemplatesTable,
			Down:        restoreWeaponTemplatesTable,
		},
		{
			Version:     "006_add_detailed_description",
			Description: "Add detailed_description field to cards table",
			Up:          addDetailedDescriptionField,
			Down:        removeDetailedDescriptionField,
		},
		{
			Version:     "007_add_slot_field",
			Description: "Add slot field to cards table for equipment slots",
			Up:          addSlotField,
			Down:        removeSlotField,
		},
		{
			Version:     "008_add_is_equipped_field",
			Description: "Add is_equipped field to inventory_items table",
			Up:          addIsEquippedField,
			Down:        removeIsEquippedField,
		},
		{
			Version:     "009_create_characters_v2_table",
			Description: "Create characters_v2 table for new simplified character system",
			Up:          createCharactersV2Table,
			Down:        dropCharactersV2Table,
		},
		{
			Version:     "010_add_text_formatting_fields",
			Description: "Add text_alignment and text_font_size fields to cards table",
			Up:          addTextFormattingFields,
			Down:        removeTextFormattingFields,
		},
		{
			Version:     "011_add_detailed_description_toggle",
			Description: "Add show_detailed_description, detailed_description_alignment and detailed_description_font_size fields to cards table",
			Up:          addDetailedDescriptionToggleFields,
			Down:        removeDetailedDescriptionToggleFields,
		},
		{
			Version:     "012_fix_character_v2_foreign_key",
			Description: "Fix foreign key constraint for character_id in inventories table to reference characters_v2",
			Up:          fixCharacterV2ForeignKey,
			Down:        restoreCharacterForeignKey,
		},
		{
			Version:     "013_add_performance_indexes",
			Description: "Add performance indexes for inventory operations",
			Up:          addPerformanceIndexes,
			Down:        removePerformanceIndexes,
		},
		{
			Version:     "014_add_equipped_slot",
			Description: "Add equipped_slot field to inventory_items table",
			Up:          addEquippedSlotField,
			Down:        removeEquippedSlotField,
		},
		{
			Version:     "015_add_effects",
			Description: "Add effects field to cards table",
			Up:          addEffectsField,
			Down:        removeEffectsField,
		},
		{
			Version:     "016_create_shops",
			Description: "Create shops table to persist generated shop assortments",
			Up:          createShopsTable,
			Down:        dropShopsTable,
		},
		{
			Version:     "017_create_actions",
			Description: "Create actions table for D&D actions",
			Up:          createActionsTable,
			Down:        dropActionsTable,
		},
		{
			Version:     "018_create_effects",
			Description: "Create effects table for D&D passive effects",
			Up:          createEffectsTable,
			Down:        dropEffectsTable,
		},
		{
			Version:     "019_add_weapon_type",
			Description: "Add weapon_type field to cards table",
			Up:          addWeaponTypeField,
			Down:        removeWeaponTypeField,
		},
		{
			Version:     "020_add_character_v3_proficiencies",
			Description: "Add weapon_proficiencies, damage_resistances, language_proficiencies, armor_proficiencies fields to characters table",
			Up:          addCharacterV3ProficienciesFields,
			Down:        removeCharacterV3ProficienciesFields,
		},
		{
			Version:     "021_add_image_library_item_fields",
			Description: "Add item_type, weapon_type, armor_type, slot fields to image_library table",
			Up:          addImageLibraryItemFields,
			Down:        removeImageLibraryItemFields,
		},
		{
			Version:     "022_remove_actions_resource_check",
			Description: "Remove CHECK constraint from actions.resource column to support multiple resources",
			Up:          removeActionsResourceCheck,
			Down:        restoreActionsResourceCheck,
		},
		{
			Version:     "023_add_action_distance",
			Description: "Add distance field to actions table",
			Up:          addActionDistanceField,
			Down:        removeActionDistanceField,
		},
		{
			Version:     "024_add_effects_resources_to_characters_v2",
			Description: "Add active_effects, resources, max_resources fields to characters_v2 table",
			Up:          addEffectsResourcesToCharactersV2,
			Down:        removeEffectsResourcesFromCharactersV2,
		},
		{
			Version:     "025_update_rage_action",
			Description: "Update action_barbarian_rage_2 with script and resources",
			Up:          updateRageAction,
			Down:        rollbackRageAction,
		},
		{
			Version:     "026_add_attunement_range_fields",
			Description: "Add requires_attunement and range fields to cards table",
			Up:          addAttunementRangeFields,
			Down:        removeAttunementRangeFields,
		},
		{
			Version:     "027_add_elemental_damage_fields",
			Description: "Add elemental_damage_value and elemental_damage_type fields to cards table",
			Up:          addElementalDamageFields,
			Down:        removeElementalDamageFields,
		},
		{
			Version:     "028_add_battle_profile_field",
			Description: "Add battle_profile jsonb field to cards table",
			Up:          addBattleProfileField,
			Down:        removeBattleProfileField,
		},
		{
			Version:     "029_add_custom_rarity_color",
			Description: "Add custom_rarity_color field to cards table for custom rarity",
			Up:          addCustomRarityColorField,
			Down:        removeCustomRarityColorField,
		},
		{
			Version:     "030_create_spells",
			Description: "Create spells table for D&D spells",
			Up:          createSpellsTable,
			Down:        dropSpellsTable,
		},
		{
			Version:     "031_spells_arrays_to_jsonb",
			Description: "Convert spells array columns (classes/subclasses/save_types/tags) from text[] to jsonb",
			Up:          convertSpellArraysToJsonb,
			Down:        revertSpellArraysToTextArray,
		},
		{
			Version:     "032_spells_widen_text_columns",
			Description: "Widen spells casting_time/range/duration/area to TEXT (long reaction triggers)",
			Up:          widenSpellTextColumns,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "033_create_feats",
			Description: "Create feats table for D&D feats",
			Up:          createFeatsTable,
			Down:        func(db *sql.DB) error { _, err := db.Exec("DROP TABLE IF EXISTS feats CASCADE"); return err },
		},
		{
			Version:     "034_create_backgrounds",
			Description: "Create backgrounds table for D&D backgrounds",
			Up:          createBackgroundsTable,
			Down:        func(db *sql.DB) error { _, err := db.Exec("DROP TABLE IF EXISTS backgrounds CASCADE"); return err },
		},
		{
			Version:     "035_containers_and_bg_equipment",
			Description: "Add container fields to cards and equipment_options to backgrounds",
			Up:          addContainersAndBgEquipment,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "036_card_price_currency",
			Description: "Make cards.price numeric, add price_currency and price_abbreviated",
			Up:          addCardPriceCurrency,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "037_create_races",
			Description: "Create races table for D&D species",
			Up:          createRacesTable,
			Down:        func(db *sql.DB) error { _, err := db.Exec("DROP TABLE IF EXISTS races CASCADE"); return err },
		},
		{
			Version:     "038_mechanics_and_race_abilities",
			Description: "Add mechanics jsonb to effects/actions and related abilities to races",
			Up:          addMechanicsAndRaceAbilities,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "039_create_classes",
			Description: "Create classes table and add race level progression",
			Up:          createClassesAndRaceProgression,
			Down:        func(db *sql.DB) error { _, err := db.Exec("DROP TABLE IF EXISTS classes CASCADE"); return err },
		},
		{
			Version:     "040_create_characters_v3",
			Description: "Create characters_v3 table (entity-referencing character storage)",
			Up:          createCharactersV3Table,
			Down:        func(db *sql.DB) error { _, err := db.Exec("DROP TABLE IF EXISTS characters_v3 CASCADE"); return err },
		},
		{
			Version:     "041_feat_related_abilities",
			Description: "Add related_effects/related_actions jsonb to feats",
			Up:          addFeatRelatedAbilities,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "042_forge_mvp_content",
			Description: "Seed forge MVP class abilities, feat effects, normalize background skills",
			Up:          seedForgeMVPContent,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "043_character_rule_state",
			Description: "Add rule state and derived rule fields to characters_v3",
			Up:          addCharacterRuleStateFields,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "044_wizard_spell_choices",
			Description: "Make wizard spellcasting grant spell choices",
			Up:          updateWizardSpellChoices,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "045_create_resources",
			Description: "Create resource definitions for actions and mechanics",
			Up:          createResourcesTable,
			Down:        func(db *sql.DB) error { _, err := db.Exec("DROP TABLE IF EXISTS resources CASCADE"); return err },
		},
		{
			Version:     "046_expand_effect_types",
			Description: "Allow semantic effect type categories",
			Up:          expandEffectTypes,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "047_spell_resources",
			Description: "Add resources jsonb to spells (multi-resource cost)",
			Up:          addSpellResources,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "048_character_events",
			Description: "Create character_events table for engine event log",
			Up:          createCharacterEventsTable,
			Down:        func(db *sql.DB) error { _, err := db.Exec("DROP TABLE IF EXISTS character_events CASCADE"); return err },
		},
		{
			Version:     "049_character_runtime",
			Description: "Add runtime jsonb fields to characters_v3 (equipment, inventory, resources)",
			Up:          addCharacterRuntimeFields,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "050_mvp_equipment",
			Description: "Seed MVP equipment cards for inventory testing",
			Up:          seedMvpEquipmentCards,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "051_race_subrace",
			Description: "Add is_subrace and parent_race_id to races",
			Up:          addRaceSubrace,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "052_race_subrace_level",
			Description: "Add subrace_level to races",
			Up:          addSubraceLevel,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "053_migrate_legacy_subraces",
			Description: "Convert legacy subfeature lineage choices into subrace race entities",
			Up:          migrateLegacySubraces,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "054_elf_subrace_content",
			Description: "Fill Drow and Wood Elf subrace descriptions and traits (PHB 2024)",
			Up:          seedElfSubraceContent,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "055_dragonborn_subraces",
			Description: "Create 10 Dragonborn ancestry subraces (PHB 2024)",
			Up:          seedDragonbornSubraces,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "056_spell_mechanics",
			Description: "Add mechanics jsonb to spells (unified mechanics, G8-G9)",
			Up:          addSpellMechanics,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "057_class_recommended_abilities",
			Description: "Add recommended_abilities jsonb to classes (point-buy defaults)",
			Up:          addClassRecommendedAbilities,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "058_card_mechanics",
			Description: "Add mechanics jsonb to cards (unified item mechanics)",
			Up:          addCardMechanics,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "059_class_subclasses",
			Description: "Add subclass fields to classes (is_subclass, parent_class_id, subclass_level, related_effects/actions)",
			Up:          addClassSubclasses,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "060_resource_spent_image",
			Description: "Add image_url_spent to resources (spent-charge look)",
			Up:          addResourceSpentImage,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "061_class_equipment_options",
			Description: "Add equipment_options jsonb to classes (starting gear variants A/B/C)",
			Up:          addClassEquipmentOptions,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "062_basic_actions",
			Description: "Seed core PHB actions (unarmed/weapon/offhand/dodge) as editable Action entities (type='basic')",
			Up:          seedBasicActions,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "063_create_variables",
			Description: "Create variables table (name, type number|dice, default_value) + seed core variable definitions",
			Up:          createVariablesTable,
			Down:        func(db *sql.DB) error { _, err := db.Exec("DROP TABLE IF EXISTS variables CASCADE"); return err },
		},
		{
			Version:     "064_create_conditions",
			Description: "Create conditions table (self/projected modifiers + note as data) + seed 13 PHB 2024 conditions",
			Up:          createConditionsTable,
			Down:        func(db *sql.DB) error { _, err := db.Exec("DROP TABLE IF EXISTS conditions CASCADE"); return err },
		},
		{
			Version:     "065_conditions_as_effects",
			Description: "Unify conditions into effects (effect_type='condition' + scoped-modifier mechanics); drop conditions table",
			Up:          conditionsAsEffects,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "066_drop_spell_legacy_fields",
			Description: "Drop legacy spell columns attack_roll/saving_throw/save_types (превью выводится из mechanics)",
			Up:          dropSpellLegacyFields,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "067_card_enchant_bonus",
			Description: "Add cards.enchant_bonus (магический бонус оружия +N к атаке/урону); backfill из имени '+N'",
			Up:          addCardEnchantBonus,
			Down: func(db *sql.DB) error {
				_, err := db.Exec("ALTER TABLE cards DROP COLUMN IF EXISTS enchant_bonus")
				return err
			},
		},
		{
			Version:     "068_dash_disengage_actions",
			Description: "Seed базовых действий Рывок (Dash) и Отход (Disengage) как редактируемые Action(type='basic')",
			Up:          seedDashDisengageActions,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "069_fix_dash_disengage",
			Description: "Убрать дубли Рывок/Отход; Рывок даёт +Скорость до начала след. хода (модификатор), оба type='basic', без ограничения использований",
			Up:          fixDashDisengageActions,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "070_create_concepts",
			Description: "Create concepts dictionary (глоссарий понятий: пояснения, не выражаемые сущностью)",
			Up:          createConceptsTable,
			Down:        func(db *sql.DB) error { _, err := db.Exec("DROP TABLE IF EXISTS concepts CASCADE"); return err },
		},
		{
			Version:     "071_widen_cards_damage_type_check",
			Description: "Расширить cards_damage_type_check: разрешить стихийные типы (acid/fire/…) как основной damage_type",
			Up:          widenCardsDamageTypeCheck,
			Down:        restoreCardsDamageTypeCheck,
		},
		{
			Version:     "072_widen_actions_action_type_check",
			Description: "Расширить actions_action_type_check: добавить species_ability (тип действия «Умение вида»)",
			Up:          widenActionsActionTypeCheck,
			Down:        restoreActionsActionTypeCheck,
		},
		{
			Version:     "073_add_effects_repeatable",
			Description: "Флаг repeatable у эффектов (повторяемый: складывается, можно выбрать несколько раз в конструкторе)",
			Up:          addEffectsRepeatable,
			Down: func(db *sql.DB) error {
				_, err := db.Exec("ALTER TABLE effects DROP COLUMN IF EXISTS repeatable")
				return err
			},
		},
		{
			Version:     "074_create_encounters",
			Description: "Серверная сущность боя (encounters) + журнал изменений (encounter_events) для онлайн-синхронизации через SSE/LISTEN-NOTIFY",
			Up:          createEncounterTables,
			Down:        dropEncounterTables,
		},
		{
			Version:     "075_character_current_encounter",
			Description: "Связь персонаж→бой (current_encounter_id) для отображения «в бою» и правила «один бой на персонажа»",
			Up:          addCharacterCurrentEncounter,
			Down: func(db *sql.DB) error {
				_, err := db.Exec("ALTER TABLE characters_v3 DROP COLUMN IF EXISTS current_encounter_id")
				return err
			},
		},
		{
			Version:     "076_add_card_mastery",
			Description: "Свойство искусности оружия (Weapon Mastery, PHB 2024): структурная ссылка card.mastery → id эффекта-мастерства (раньше связь жила только текстом в description)",
			Up:          addCardMastery,
			Down:        removeCardMastery,
		},
		{
			Version:     "077_add_name_en",
			Description: "Оригинальное (английское) название сущностей: name_en на всех 11 каталожных таблицах — показывается под основным названием в интерфейсных отображениях при включённой настройке",
			Up:          addNameEn,
			Down:        removeNameEn,
		},
		{
			Version:     "078_restore_feat_slot_effects",
			Description: "Восстановление слотов-пикеров черт (pf_1..pf_7, asi_ability_choice): их soft-удаление оставило 51 битую ссылку в level_progression всех 12 классов — черты на 8/12/16/19 уровнях молча не выдавались",
			Up:          restoreFeatSlotEffects,
			Down:        unrestoreFeatSlotEffects,
		},
		{
			Version:     "079_expand_card_rarities",
			Description: "Разрешить relic и custom для карточек предметов",
			Up:          expandCardRarities,
			Down:        contractCardRarities,
		},
		{
			Version:     "080_character_manual_entities",
			Description: "Ручные действия, эффекты и ресурсы в листе characters_v3",
			Up:          addCharacterManualEntities,
			Down:        removeCharacterManualEntities,
		},
		{
			Version:     "081_content_support_certification",
			Description: "Статус и версия механической поддерживаемости каталожных сущностей с автоматической инвалидизацией после редактирования",
			Up:          addContentSupportCertification,
			Down:        removeContentSupportCertification,
		},
		{
			Version:     "082_character_system_metadata",
			Description: "Принадлежность characters_v3 игровой системе, версии правил, типу владения и версии схемы",
			Up:          addCharacterSystemMetadata,
			Down:        removeCharacterSystemMetadata,
		},
		{
			Version:     "083_certify_micro_micro_content",
			Description: "Сертификация 37 сущностей acceptance-среза micro-micro-MVP",
			Up:          certifyMicroMicroContent,
			Down:        uncertifyMicroMicroContent,
		},
		{
			Version:     "084_certify_micro_micro_qa_fixes",
			Description: "Повторная сертификация исправлений ручной приёмки и механических подвидов эльфа/драконорождённого",
			Up:          certifyMicroMicroQaFixes,
			Down:        uncertifyMicroMicroQaFixes,
		},
		{
			Version:     "085_refresh_transitive_micro_micro_certifications",
			Description: "Обновление транзитивных хэшей Волшебника, Человека, Солдата и Преступника после исправления зависимостей",
			Up:          refreshTransitiveMicroMicroCertifications,
			Down:        unrefreshTransitiveMicroMicroCertifications,
		},
		{
			Version:     "086_repair_content_mechanics",
			Description: "Добавить passive-activation состояниям и честные narrative/частичные механики фичам Кулачника",
			Up:          repairContentMechanics,
			// Откат не удаляет и не обнуляет каталожные данные.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "087_idempotent_character_events",
			Description: "Идемпотентная пакетная запись журнала персонажа по клиентскому UUID",
			Up:          addCharacterEventIdempotency,
			// Поле и индекс оставляем: откат не должен терять данные или защиту от дублей.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "088_normalize_spell_targeting_ranges",
			Description: "Строковые дистанции Наставления, Благословения и Усыпления по правилам 2024",
			Up:          normalizeSpellTargetingRanges,
			// Нормализация не удаляет данные и не должна откатываться к невалидной schema.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "089_repair_spell_targeting_certifications",
			Description: "Восстановить support-статусы и production-хэши после нормализации дистанций",
			Up:          repairSpellTargetingCertifications,
			// Сертификация не удаляется при откате, чтобы сущности не исчезали из verified-каталога.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "090_create_canonical_runtime",
			Description: "Additive canonical rules runtime: sessions, commands, jobs, events, snapshots, decisions and outbox",
			Up:          createCanonicalRuntime,
			// Canonical runtime records are retained on rollback; destructive cleanup is intentionally manual.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "091_add_attack_runtime_v4",
			Description: "Additive schema-v4 Attack-action and grapple snapshot guards and indexes",
			Up:          addAttackRuntimeV4,
			// Snapshot history and its query/index contract are retained on rollback.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "092_add_world_runtime_v5",
			Description: "Fail-closed schema-v5 world, release, lifecycle, item and Warlock Pact snapshot guards",
			Up:          addWorldRuntimeV5,
			// World snapshots are append-only; the validator and indexes are retained on rollback.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "093_add_content_migration_receipts",
			Description: "Server-issued ledger for exact guarded content create/rollback",
			Up:          addContentMigrationReceipts,
			// Receipts are retained as an audit trail; dropping them would reopen
			// arbitrary hard-delete and erase proof of completed rollback.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "094_harden_canonical_transport",
			Description: "Fail-closed canonical transport identities, release/serializer bindings, ACLs and event adjacency",
			Up:          hardenCanonicalTransport,
			// Identity and integrity constraints protect durable history and are retained.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "095_add_character_runtime_commands",
			Description: "Atomic idempotent multi-character runtime persistence with revision CAS",
			Up:          addCharacterRuntimeCommands,
			// Runtime revisions and the command ledger are durable consistency
			// evidence; rollback must not erase or reopen already committed writes.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "096_lock_certified_content_mechanics",
			Description: "Необратимый DB-guard для полностью сертифицированных действий, эффектов и заклинаний",
			Up:          lockCertifiedContentMechanics,
			// Снятие защиты требует отдельной явно проверяемой policy-миграции.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "097_repair_live_mvp_content_contracts",
			Description: "Исправить ссылки и явную экономику live-MVP механик до сертификации",
			Up:          repairLiveMvpContentContracts,
			// Исправленные механические контракты не откатываются к неисполняемому состоянию.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "098_restore_live_mvp_starting_equipment",
			Description: "Восстановить soft-deleted карточки стартовых доспехов, на которые ссылаются live-MVP классы",
			Up:          restoreLiveMvpStartingEquipment,
			// Повторное soft-delete снова создаст висячие ссылки, поэтому откат намеренно пуст.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "099_apply_disengage_runtime_effect",
			Description: "Выразить Отход общим deny-модификатором до начала следующего хода",
			Up:          applyDisengageRuntimeEffect,
			// Возврат к narrative-only снова сделал бы действие механически пустым.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "100_create_data_driven_monsters",
			Description: "Каталог data-driven монстров и стартовые SRD 5.2.1 существа ближнего боя",
			Up:          createDataDrivenMonsters,
			// Монстры могут стать пользовательским контентом; откат схемы не должен удалять их.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "101_pin_tactical_basic_action_targets",
			Description: "Закрепить явные self-targeting факты базовых действий для тактической доски",
			Up:          pinTacticalBasicActionTargets,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "102_revoke_invalid_feather_fall_certification",
			Description: "Отозвать ложную полную сертификацию narrative-only механики Падения пёрышком",
			Up:          revokeInvalidFeatherFallCertification,
			// Журнал отзыва и восстановленный DB-guard являются аудиторским следом и не откатываются.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "103_revoke_invalid_mage_hand_certification",
			Description: "Отозвать ложную полную сертификацию narrative-only механики Волшебной руки",
			Up:          revokeInvalidMageHandCertification,
			// Журнал отзыва и восстановленный DB-guard являются аудиторским следом и не откатываются.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "104_seed_recommended_skill_choices",
			Description: "Добавить sidecar-рекомендации навыков без изменения сертифицированного контента",
			Up:          seedRecommendedSkillChoices,
			Down:        removeRecommendedSkillChoices,
		},
		{
			Version:     "105_repair_active_action_targeting",
			Description: "Добавить явные actor-target контракты активным расовым и предметным действиям",
			Up:          repairActiveActionTargeting,
			// Контракты исправляют исполняемость контента и намеренно не откатываются.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "106_repair_preserved_locked_action_targeting",
			Description: "Отозвать устаревший сертификат и исправить actor-target контракт, пропущенный ранней версией 105",
			Up:          repairPreservedLockedActionTargeting,
			// Отзыв сертификата и исправленный контракт являются аудиторским фактом и не откатываются.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "107_normalize_live_happy_path_content",
			Description: "Материализовать legacy-подвиды, оружие, расходники и class-id заклинаний до строгого rules runtime",
			Up:          normalizeLiveHappyPathContent,
			// Данные становятся явными правилами; возврат к неисполняемым legacy-полям не поддерживается.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "108_split_weapon_actions_and_unlock_metadata",
			Description: "Разделить рукопашную и дальнобойную атаку и ограничить lock только mechanics-блоком",
			Up:          splitWeaponActionsAndUnlockMetadata,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "109_normalize_goliath_ancestry",
			Description: "Восстановить шесть вариантов Наследия великанов и их событийные способности",
			Up:          normalizeGoliathAncestry,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "110_deduplicate_goliath_ancestry",
			Description: "Перенести выборы на канонические варианты Наследия великанов и скрыть краткоживущие дубликаты",
			Up:          deduplicateGoliathAncestry,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "111_align_ranged_weapon_action_declaration",
			Description: "Выровнять метаданные дальнобойной атаки с единым декларативным release-источником",
			Up:          alignRangedWeaponActionDeclaration,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "112_inherit_lineage_source",
			Description: "Наследовать отсутствующий источник варианта вида от его родительского вида",
			Up:          inheritLineageSource,
			// Явный источник устраняет неоднозначность каталога и не откатывается в NULL.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "113_repair_goliath_reaction_authority",
			Description: "Закрепить единственный Action-источник Каменной стойкости и удалить реакцию-дубль эффекта",
			Up:          repairGoliathReactionAuthority,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "114_repair_class_starting_equipment_references",
			Description: "Перевыпустить наборы снаряжения пяти классов через каноничные PHB 2024 идентичности",
			Up:          repairClassStartingEquipmentReferences,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "115_repair_goliath_stone_targeting_contract",
			Description: "Выровнять self-target Каменной стойкости со строгим контрактом компилятора",
			Up:          repairGoliathStoneTargetingContract,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     halfCasterSpellcastingMigrationVersion,
			Description: "Добавить каноничные характеристики колдовства паладина и следопыта",
			Up:          repairHalfCasterSpellcastingContract,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     certifiedMetadataProjectionMigrationVersion,
			Description: "Согласовать сертификацию и блокировку с редактируемыми полями представления",
			Up:          alignCertifiedMetadataProjection,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     bardSpellcastingMigrationVersion,
			Description: "Добавить каноничную характеристику колдовства барда и отозвать ложный сертификат",
			Up:          repairBardSpellcastingContract,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     sleepSpellClassListMigrationVersion,
			Description: "Добавить каноничные списки классов Усыплению и отозвать ложный сертификат",
			Up:          repairSleepSpellClassListContract,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     bardicInspirationMigrationVersion,
			Description: "Выдать союзнику механическую кость Вдохновения барда и отозвать ложный сертификат",
			Up:          repairBardicInspirationBoonContract,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     spearWeaponProfileMigrationVersion,
			Description: "Материализовать строгий профиль копья для боя и межлистовых действий",
			Up:          repairSpearWeaponProfile,
			// Возврат к неисполняемым display-полям оружия не поддерживается.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     mageHandControlMigrationVersion,
			Description: "Заменить внутреннюю заметку Волшебной руки инструкцией игроку",
			Up:          repairMageHandControlNarrative,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     sleep2024LifecycleMigrationVersion,
			Description: "Исправить двухступенчатый цикл Усыпления и добавить пробуждение через Помощь",
			Up:          repairSleep2024Lifecycle,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     fireBoltUpcastDescriptionMigrationVersion,
			Description: "Исправить кость усиления Огненного снаряда в карточке",
			Up:          repairFireBoltUpcastDescription,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     miniMVPBaseStylesOriginMigrationVersion,
			Description: "Материализовать исполняемые контракты базовых механик, боевых стилей и черт происхождения",
			Up:          repairMiniMVPBaseStylesOriginRuntime,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     miniMVPLimitedActionUsesMigrationVersion,
			Description: "Связать ограниченные действия базовых механик и черт происхождения с их uses-пулами",
			Up:          repairMiniMVPLimitedActionUses,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     crafterInPlayChoiceMigrationVersion,
			Description: "Сделать выбор предмета Самоделкина явным выбором во время игры",
			Up:          repairCrafterInPlayChoice,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     missingWeaponMasteryProfilesMigrationVersion,
			Description: "Материализовать строгие профили оружия для мастерств Рассечение и Толчок",
			Up:          repairMissingWeaponMasteryProfiles,
			// Возврат к неисполняемым display-полям оружия не поддерживается.
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelOneSpeciesRuntimeContractsMigrationVersion,
			Description: "Исправить доступ Лесного гнома к Разговору с животными и формулу Целебных рук Аасимара",
			Up:          repairLevelOneSpeciesRuntimeContracts,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelOneMonkRuntimeContractsMigrationVersion,
			Description: "Перенести Фокус монаха на 2 уровень и материализовать Боевые искусства",
			Up:          repairLevelOneMonkRuntimeContracts,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     barbarianRageStackingMigrationVersion,
			Description: "Сделать повторную Ярость обновлением длительности без удвоения её эффектов",
			Up:          repairBarbarianRageStacking,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     woodElfSpeedMigrationVersion,
			Description: "Исправить бонус скорости лесного эльфа с 35 до +5 фт.",
			Up:          repairWoodElfSpeed,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     cloudGoliathTeleportMigrationVersion,
			Description: "Нормализовать телепортацию облачного голиафа к каноническому movement.value",
			Up:          repairCloudGoliathTeleport,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     friendsMindSliverCantripMigrationVersion,
			Description: "Исправить автоуспех Дружбы и одноразовый штраф спасброска Расщепления разума",
			Up:          repairFriendsMindSliverCantrips,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     trueStrikeCantripMigrationVersion,
			Description: "Исправить оружейную атаку и выбор типа урона Меткого удара",
			Up:          repairTrueStrikeCantrip,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     trueStrikeZeroDamageMigrationVersion,
			Description: "Скрыть неактивную нулевую строку усиления Меткого удара",
			Up:          suppressTrueStrikeZeroDamage,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     miniMVPSpellClarityMigrationVersion,
			Description: "Исправить списки классов заговоров и понятность результатов заклинаний 1 уровня",
			Up:          repairMiniMVPSpellClarity,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     miniMVPSpellTriggerTimingMigrationVersion,
			Description: "Исправить окна реакций и заклинаний после попадания 1 уровня",
			Up:          repairMiniMVPSpellTriggerTiming,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     miniMVPPostHitSpellTargetsMigrationVersion,
			Description: "Исправить цели заклинаний 1 уровня после попадания",
			Up:          repairMiniMVPPostHitSpellTargets,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     miniMVPRangedPostHitSpellRangesMigrationVersion,
			Description: "Исправить дальность post-hit заклинаний следопыта",
			Up:          repairMiniMVPRangedPostHitSpellRanges,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     runtimeBoonsAreaMigrationVersion,
			Description: "Материализовать милости как эффекты библиотеки и исправить сферу Брызг кислоты",
			Up:          materializeRuntimeBoonsAndAcidSplashArea,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     polymorphedConditionMigrationVersion,
			Description: "Материализовать библиотечное состояние Превращённый",
			Up:          materializePolymorphedCondition,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     miniMVPAreaTargetingMigrationVersion,
			Description: "Исправить оставшиеся области заклинаний mini-MVP",
			Up:          repairMiniMVPAreaTargeting,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     conditionLibraryIconsMigrationVersion,
			Description: "Материализовать недостающие иконки библиотечных состояний",
			Up:          materializeConditionLibraryIcons,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     miniMVPRuntimeEffectsMigrationVersion,
			Description: "Материализовать длительные эффекты mini-MVP в библиотеке",
			Up:          materializeMiniMVPRuntimeEffects,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     runtimeEffectIconsMigrationVersion,
			Description: "Заполнить отсутствующие иконки runtime-эффектов",
			Up:          fillRuntimeEffectIcons,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     baseEquipment2024MigrationVersion,
			Description: "Материализовать каноничные профили оружия и доспехов PHB 2024",
			Up:          materializeBaseEquipment2024,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     baseEquipmentDescriptionMigrationVersion,
			Description: "Заменить устаревшие тексты базовых доспех правилами 2024",
			Up:          repairBaseEquipmentDescriptions,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     baseEquipmentRuntimeMigrationVersion,
			Description: "Исправить runtime-механику расходников и зон снаряжения",
			Up:          repairBaseEquipmentRuntime,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     baseEquipmentSheetUtilityMigrationVersion,
			Description: "Включить листовые действия базового снаряжения без несуществующего free-action ресурса",
			Up:          repairBaseEquipmentSheetUtilities,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     baseEquipmentHealersKitTargetingMigrationVersion,
			Description: "Исправить выбор цели комплекта целителя",
			Up:          repairBaseEquipmentHealersKitTargeting,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     baseEquipmentHealersKitOwnershipMigrationVersion,
			Description: "Привязать проверку стабилизации к выбранной цели",
			Up:          repairBaseEquipmentHealersKitOwnership,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     combatAreasMigrationVersion,
			Description: "Материализовать эффекты предметов и событийные области боя",
			Up:          materializeCombatAreas,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     characterClassLevelsMigrationVersion,
			Description: "Persist per-class levels for level-up and multiclass characters",
			Up:          addCharacterClassLevels,
			Down: func(db *sql.DB) error {
				_, err := db.Exec("ALTER TABLE characters_v3 DROP COLUMN IF EXISTS class_levels; ALTER TABLE classes DROP COLUMN IF EXISTS multiclass_proficiencies")
				return err
			},
		},
		{
			Version:     levelTwoClassFeaturesMigrationVersion,
			Description: "Materialize executable D&D 2024 level-two class feature contracts",
			Up:          materializeLevelTwoClassFeatures,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelTwoActorTargetingMigrationVersion,
			Description: "Repair explicit actor targeting on level-two self actions",
			Up:          repairLevelTwoActorTargeting,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     wizardLevelTwoSpellbookMigrationVersion,
			Description: "Scale Wizard prepared spells and merge level-up spellbook additions",
			Up:          repairWizardLevelTwoSpellbook,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     retiredStartingEquipmentMigrationVersion,
			Description: "Replace retired MVP weapon and shield identities in characters and class equipment",
			Up:          repairRetiredStartingEquipment,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     wildCompanionTargetingMigrationVersion,
			Description: "Repair Wild Companion world targeting contracts",
			Up:          repairWildCompanionTargeting,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     rangerFavoredEnemy2024MigrationVersion,
			Description: "Replace obsolete Ranger Favored Enemy with its 2024 Hunter's Mark contract",
			Up:          repairRangerFavoredEnemy2024,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     wildCompanionRuntimeMigrationVersion,
			Description: "Replace generic Wild Companion marker with canonical familiar runtime",
			Up:          repairWildCompanionRuntime,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     helpActionAdvantageMigrationVersion,
			Description: "Replace malformed Help die boon with exact one-roll Advantage",
			Up:          repairHelpActionAdvantage,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelTwoRuntimeRepairMigrationVersion,
			Description: "Repair exact level-2 action timing and Wild Shape runtime choices",
			Up:          repairLevelTwoRuntimeContracts,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelTwoRuntimeReapplyMigrationVersion,
			Description: "Reapply exact Wild Shape runtime choices after production verification",
			Up:          reapplyLevelTwoRuntimeContracts,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelTwoClassCertificationMigrationVersion,
			Description: "Certify the twelve level-two base classes and repair Turn Undead emanation targeting",
			Up:          certifyLevelTwoClasses,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelThreeCoreMigrationVersion,
			Description: "Materialize executable level-three base-class features and resources",
			Up:          materializeLevelThreeCore,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelFiveSpellsMigrationVersion,
			Description: "Normalize executable PHB level-two and level-three spell contracts",
			Up:          materializeLevelFiveSpells,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelFiveProgressionMigrationVersion,
			Description: "Materialize level-four and level-five class, subclass, and species progression",
			Up:          materializeLevelFiveProgression,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     multiclassSubclassesMigrationVersion,
			Description: "Persist and validate one subclass selection per owning class",
			Up: func(db *sql.DB) error {
				gormDB, err := gorm.Open(postgres.New(postgres.Config{Conn: db}), &gorm.Config{})
				if err != nil {
					return err
				}
				return addMulticlassSubclasses(gormDB)
			},
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelFiveRuntimeHardeningMigrationVersion,
			Description: "Harden level-five attack, spell-grant, reaction, and trigger contracts",
			Up:          hardenLevelFiveRuntime,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelFourGeneralFeatsMigrationVersion,
			Description: "Materialize level-four General-feat choices and missing class gates",
			Up:          materializeLevelFourGeneralFeats,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     generalSpellFeatSignaturesMigrationVersion,
			Description: "Materialize spell-linked General-feat signature mechanics",
			Up:          materializeGeneralSpellFeatSignatures,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     generalFeatSignaturesMigrationVersion,
			Description: "Materialize non-spell General-feat signature mechanics",
			Up:          materializeGeneralFeatSignatures,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     speciesLevelledSpellAccessMigrationVersion,
			Description: "Repair levelled species spell access labels",
			Up:          repairSpeciesLevelledSpellAccess,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     generalFeatEffectClarityMigrationVersion,
			Description: "Expose complete General-feat rules on linked sheet effect cards",
			Up:          clarifyGeneralFeatEffectCards,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     generalFeatActionPayloadRepairVersion,
			Description: "Repair General-feat action payloads for the shared executor",
			Up:          repairGeneralFeatActionPayloads,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     wizardCantripGrowthRepairVersion,
			Description: "Repair the Wizard level-four cantrip growth grant",
			Up:          repairWizardCantripGrowth,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelFiveStrictConditionsMigrationVersion,
			Description: "Replace level-five spell and subclass generic conditions with exact library effects",
			Up:          repairLevelFiveStrictConditions,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     generalFeatChoiceIntegrityRepairVersion,
			Description: "Repair atomic and repeat-instance General-feat choices",
			Up:          repairGeneralFeatChoiceIntegrity,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelFiveBaseProgressionRepairVersion,
			Description: "Repair level-five spell, resource, invocation and Sneak Attack progression",
			Up:          repairLevelFiveBaseProgression,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     warlockInvocationsLevelFiveVersion,
			Description: "Materialize the complete Warlock invocation catalog through level five",
			Up:          materializeWarlockInvocationsLevelFive180,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelFiveSubclassActionsRepairVersion,
			Description: "Repair level-five subclass action costs, uses and strict condition grants",
			Up:          repairLevelFiveSubclassActions,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     generalFeatRuntimeIntegrityVersion,
			Description: "Repair level-four General-feat runtime mechanics and duration ownership",
			Up:          repairGeneralFeatRuntimeIntegrity,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     speciesLevelFiveIntegrityVersion,
			Description: "Repair species features and damage riders through level five",
			Up:          repairSpeciesLevelFiveIntegrity,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     d20InterruptsMigrationVersion,
			Description: "Materialize persisted Cutting Words and Warding Flare d20 interrupts",
			Up:          materializeD20Interrupts,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     classLevelFiveIntegrityVersion,
			Description: "Repair audited class and subclass mechanics through level five",
			Up:          repairClassLevelFiveIntegrity,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelFiveSpellIntegrityVersion,
			Description: "Repair audited level-two and level-three spell targeting and semantics",
			Up:          repairLevelFiveSpellIntegrity,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     remainingLevelFiveGeneralFeatsVersion,
			Description: "Materialize the remaining level-five General feat runtime mechanics",
			Up:          materializeRemainingLevelFiveGeneralFeats,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     wizardMemorizeSpellMigrationVersion,
			Description: "Materialize Wizard Memorize Spell as a short-rest preparation decision",
			Up:          materializeWizardMemorizeSpell,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     speciesTransformationRuntimeVersion,
			Description: "Repair level-five Aasimar and Goliath transformation runtime mechanics",
			Up:          repairSpeciesTransformationRuntime,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     sorcererLevelFiveRuntimeVersion,
			Description: "Repair Sorcerer level-five spell ownership and rest-bound restoration",
			Up:          repairSorcererLevelFiveRuntime,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelFiveSpellAreaRuntimeVersion,
			Description: "Repair level-five Heat Metal cost and cylinder area runtime",
			Up:          repairLevelFiveSpellAreaRuntime,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     levelFiveSpellInteractionRepairVersion,
			Description: "Repair level-five secondary spell interactions and long casting times",
			Up:          repairLevelFiveSpellInteractions,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     draconicSorcerySpellAbilityVersion,
			Description: "Repair explicit casting ability on Draconic Sorcery spell grants",
			Up:          repairDraconicSorcerySpellAbility,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     subclassPrimaryRuntimeVersion,
			Description: "Repair executable primary mechanics for selected level-three subclasses",
			Up:          repairSubclassPrimaryRuntime,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     ownedSummonsMigrationVersion,
			Description: "Materialize owned summon actor lifecycle for selected level-two and level-three spells",
			Up:          materializeOwnedSummons,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     mobileEmanationsMigrationVersion,
			Description: "Materialize source-following combat emanations",
			Up:          materializeMobileEmanations,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     secondWindScalingMigrationVersion,
			Description: "Scale Second Wind uses by Fighter level",
			Up:          repairSecondWindScaling,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     roguelikeRunsMigrationVersion,
			Description: "Create authoritative roguelike run aggregates and command receipts",
			Up:          createRoguelikeRuns,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     roguelikeMonstersMigrationVersion,
			Description: "Materialize the SRD roguelike monster pool and executable attacks",
			Up:          materializeRoguelikeMonsters,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "200_roguelike_wolf_riders",
			Description: "Execute SRD wolf size-gated prone riders and perceptive senses",
			Up:          materializeRoguelikeWolfRiders,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "201_roguelike_attack_ranges",
			Description: "Declare monster ranged distances and melee thrown-weapon modes",
			Up:          materializeRoguelikeAttackRanges,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "202_roguelike_trusted_combat",
			Description: "Store private pinned combat envelopes and catalogs",
			Up: func(db *sql.DB) error {
				_, err := db.Exec(`ALTER TABLE roguelike_runs
                  ADD COLUMN IF NOT EXISTS combat_envelope jsonb NOT NULL DEFAULT '{}',
                  ADD COLUMN IF NOT EXISTS combat_catalog jsonb NOT NULL DEFAULT '{}'`)
				return err
			},
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "203_roguelike_combat_journal",
			Description: "Persist private replay baselines and accepted combat decisions atomically",
			Up: func(db *sql.DB) error {
				_, err := db.Exec(`ALTER TABLE roguelike_command_receipts ADD COLUMN IF NOT EXISTS request jsonb NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS roguelike_combat_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), run_id uuid NOT NULL REFERENCES roguelike_runs(id) ON DELETE CASCADE,
 command_id uuid NOT NULL, revision bigint NOT NULL, combat_key char(64) NOT NULL,
 attempt integer NOT NULL, encounter_number integer NOT NULL, record jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(run_id, command_id), UNIQUE(run_id, revision)
);
CREATE INDEX IF NOT EXISTS idx_roguelike_combat_replay ON roguelike_combat_events(run_id, combat_key, revision);`)
				return err
			},
			Down: func(db *sql.DB) error { return nil },
		},
		{
			Version:     "204_roguelike_parry",
			Description: "Materialize single-attack Parry reactions and held NPC weapons",
			Up:          materializeRoguelikeParry,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "205_roguelike_defenses",
			Description: "Materialize undead and animated armor condition immunities and senses",
			Up:          materializeRoguelikeDefenses,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "206_roguelike_senses_skills",
			Description: "Materialize SRD monster senses and skill/save proficiencies",
			Up:          materializeRoguelikeSensesSkills,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "207_fighter_tactical_shift",
			Description: "Bind Tactical Shift to Second Wind and immediate additional movement",
			Up:          repairFighterTacticalShift,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "208_champion_critical_movement",
			Description: "Materialize Champion movement after critical hits",
			Up:          materializeChampionCriticalMovement,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "209_battle_master_foundations",
			Description: "Bind superiority dice to subclass rest resources and Student of War to real choices",
			Up:          materializeBattleMasterFoundations,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "210_battle_master_evasive",
			Description: "Materialize Evasive Footwork with a single persisted superiority roll",
			Up:          materializeBattleMasterEvasive,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "211_battle_master_menacing",
			Description: "Materialize Menacing Attack with saved original attack damage context",
			Up:          materializeBattleMasterMenacing,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "212_battle_master_trip",
			Description: "Materialize Battle Master Trip Attack",
			Up:          materializeBattleMasterTrip,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "213_battle_master_goading",
			Description: "Materialize Battle Master Goading Attack",
			Up:          materializeBattleMasterGoading,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "214_battle_master_choices",
			Description: "Choose learned Battle Master maneuvers through existing Forge",
			Up:          materializeBattleMasterChoices,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "215_battle_master_distracting",
			Description: "Materialize source-owned Distracting Strike opening",
			Up:          materializeBattleMasterDistracting,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "216_battle_master_parry",
			Description: "Materialize Battle Master Parry in held-damage reaction window",
			Up:          materializeBattleMasterParry,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "217_battle_master_rally",
			Description: "Materialize Battle Master Rally and learned maneuver choice",
			Up:          materializeBattleMasterRally,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "218_battle_master_pushing",
			Description: "Materialize Battle Master Pushing Attack with distance choice",
			Up:          materializeBattleMasterPushing,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "219_battle_master_feint",
			Description: "Materialize Battle Master Feinting Attack",
			Up:          materializeBattleMasterFeint,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "220_battle_master_checks",
			Description: "Materialize Battle Master skill check maneuvers",
			Up:          materializeBattleMasterChecks,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "221_battle_master_ambush",
			Description: "Materialize Battle Master Ambush and initiative choice",
			Up:          materializeBattleMasterAmbush,
			Down:        func(db *sql.DB) error { return nil },
		},

		{
			Version:     "222_battle_master_precision",
			Description: "Materialize Battle Master Precision Attack and post-miss continuation",
			Up:          materializeBattleMasterPrecision,
			Down:        func(db *sql.DB) error { return nil },
		},

		{
			Version:     "223_battle_master_lunging",
			Description: "Materialize Battle Master Lunging Attack and immediate movement facts",
			Up:          materializeBattleMasterLunging,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "224_battle_master_sweeping",
			Description: "Materialize learned Sweeping Attack",
			Up:          materializeBattleMasterSweeping,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "225_battle_master_riposte",
			Description: "Materialize learned Riposte with melee counterattacks",
			Up:          materializeBattleMasterRiposte,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "226_battle_master_bait_switch",
			Description: "Materialize Bait and Switch with authoritative position exchange",
			Up:          materializeBattleMasterBaitSwitch,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "227_battle_master_commander",
			Description: "Materialize Commander Strike with an Attack entry and ally reaction",
			Up:          materializeBattleMasterCommander,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "228_battle_master_maneuvering",
			Description: "Materialize Maneuvering Attack with ally reaction movement",
			Up:          materializeBattleMasterManeuvering,
			Down:        func(db *sql.DB) error { return nil },
		},
		{
			Version:     "229_battle_master_disarming",
			Description: "Materialize Disarming Attack with physical held-item drops",
			Up:          materializeBattleMasterDisarming,
			Down:        func(db *sql.DB) error { return nil },
		},
		{Version: "230_psi_warrior_foundations", Description: "Materialize separate Psi Warrior dice and rest recovery", Up: materializePsiWarriorFoundations, Down: func(db *sql.DB) error { return nil }},
		{Version: "231_psi_warrior_strike", Description: "Materialize own-turn Psionic Strike after weapon damage", Up: materializePsiWarriorStrike, Down: func(db *sql.DB) error { return nil }},
		{Version: "232_psi_warrior_protective_field", Description: "Materialize Protective Field with damage observer reactions", Up: materializePsiWarriorProtectiveField, Down: func(db *sql.DB) error { return nil }},
		{Version: "233_psi_warrior_movement", Description: "Materialize Telekinetic Movement creature transport and recharge", Up: materializePsiWarriorMovement, Down: func(db *sql.DB) error { return nil }},
		{Version: "234_psi_warrior_objects", Description: "Extend Telekinetic Movement to loose physical objects", Up: materializePsiWarriorObjects, Down: func(db *sql.DB) error { return nil }},
		{Version: "235_psi_warrior_hands", Description: "Materialize Tiny healing-potion size and Telekinetic hand transport", Up: materializePsiWarriorHands, Down: func(db *sql.DB) error { return nil }},
		{Version: "236_eldritch_knight_casting", Description: "Declare Eldritch Knight Intelligence and level-four spell preparation", Up: materializeEldritchKnightCasting, Down: func(db *sql.DB) error { return nil }},
		{Version: "237_eldritch_knight_replacement", Description: "Declare one spell and cantrip replacement per Fighter level", Up: materializeEldritchKnightReplacement, Down: func(db *sql.DB) error { return nil }},
		{Version: "238_warrior_weapon_bond", Description: "Declare two physical Fighter weapon bonds and one-hour ritual", Up: materializeWarriorWeaponBond, Down: func(db *sql.DB) error { return nil }},
		{Version: "239_roguelike_camp_clock", Description: "Preserve exact camp casting duration and rest clock remainders", Up: func(db *sql.DB) error {
			_, err := db.Exec(`ALTER TABLE roguelike_runs ADD COLUMN IF NOT EXISTS game_clock_remainder_seconds integer NOT NULL DEFAULT 0 CHECK (game_clock_remainder_seconds BETWEEN 0 AND 3599), ADD COLUMN IF NOT EXISTS last_long_rest_remainder_seconds integer NOT NULL DEFAULT 0 CHECK (last_long_rest_remainder_seconds BETWEEN 0 AND 3599)`)
			return err
		}, Down: func(db *sql.DB) error { return nil }},
		{Version: "240_roguelike_magic_weapons", Description: "Declare executable +1 weapon profiles and scope enchantments to their weapon", Up: materializeRoguelikeMagicWeapons, Down: func(db *sql.DB) error { return nil }},
		{Version: "241_fighter_style_replacement", Description: "Allow Fighter fighting style replacement on class level gain", Up: materializeFighterStyleReplacement, Down: func(db *sql.DB) error { return nil }},
		{Version: "242_fighter_tactical_mind_timing", Description: "Offer Tactical Mind after a failed ability check", Up: materializeFighterTacticalMindTiming, Down: func(db *sql.DB) error { return nil }},
		{Version: "243_dash_movement_allotment", Description: "Declare Dash as extra movement without changing Speed", Up: materializeDashMovement, Down: func(db *sql.DB) error { return nil }},
		{Version: "244_canonical_hide_action", Description: "Share canonical Hide eligibility and lifecycle across action costs", Up: materializeHideAction, Down: func(db *sql.DB) error { return nil }},
		{Version: "245_goblin_nimble_escape", Description: "Materialize Goblin Nimble Escape and advantage damage", Up: materializeGoblinNimbleEscape, Down: func(db *sql.DB) error { return nil }},
		{Version: "246_giant_wolf_spider_movement", Description: "Declare Giant Wolf Spider movement modes and Spider Climb", Up: materializeGiantWolfSpiderMovement, Down: func(db *sql.DB) error { return nil }},
		{Version: "247_monster_weapon_loadouts", Description: "Bind Bandit Captain and Warrior Veteran attacks to carried weapons", Up: materializeMonsterWeaponLoadouts, Down: func(db *sql.DB) error { return nil }},
		{Version: "248_bugbear_grab", Description: "Declare Bugbear Grab, hammer Advantage, and Abduct movement", Up: materializeBugbearGrab, Down: func(db *sql.DB) error { return nil }},
		{Version: "249_roguelike_shop_items", Description: "Executable merchant items and separately priced run copies with audited preimages", Up: materializeRoguelikeShopItems, Down: rollbackRoguelikeShopItems},
		{Version: "250_character_templates", Description: "Ownerless character templates and three Forge-validated fighter run presets", Up: createCharacterTemplates250, Down: retainCharacterTemplates250},
		{Version: "251_archer_alert_template", Description: "Forge-validated Criminal/Alert Archer, preserving existing player copies", Up: updateArcherTemplate251, Down: retainCharacterTemplates250},
		{Version: "252_template_portraits", Description: "Preset portraits and copy provenance; preserve personal artwork and combat history", Up: updateTemplatePortraits252, Down: retainCharacterTemplates250},
		{Version: "253_passive_presentations", Description: "Editable presentation catalog for data-owned combat toggles", Up: createPassivePresentations253, Down: retainCharacterTemplates250},
		{Version: "254_roguelike_party", Description: "Immutable party membership; preserve solo runs and their archived combat artifacts", Up: createRoguelikeParty254, Down: retainCharacterTemplates250},
		{Version: "255_party_potion_targets", Description: "Allow healing potions to target an adjacent ally through canonical actions", Up: materializePartyPotionTargets255, Down: retainCharacterTemplates250},
		{Version: "256_martial_classes", Description: "Barbarian and Monk run progression and shared action contracts", Up: materializeMartialClasses256, Down: retainCharacterTemplates250},
		{Version: "257_glossary_concepts", Description: "Seed 5e24 glossary concepts with formatted descriptions and cross references", Up: seedGlossaryConcepts257, Down: func(db *sql.DB) error { return nil }},
		{Version: "258_entity_tags_shop", Description: "Registered entity tags, archived legacy metadata, tag-driven run pools and merchant settings", Up: createEntityTags258, Down: retainCharacterTemplates250},
		{Version: "259_merchant_copper", Description: "Unit ammunition prices and copper-denominated merchant offers", Up: merchantCopper259, Down: retainCharacterTemplates250},
		{Version: "260_audio_presentations", Description: "Audio library and entity sound metadata independent of certified mechanics", Up: createAudio260, Down: retainCharacterTemplates250},
		{Version: "261_card_price_contract", Description: "Align numeric card prices with the public editor contract", Up: alignCardPriceContract261, Down: func(db *sql.DB) error { return nil }},
		{Version: itemSourceClassification262Version, Description: "Classify reviewed PH equipment sources and seed player availability tag", Up: classifyItemSources262, Down: refuseItemSourceClassification262Down},
		OAuth263Migration(),
		{Version: "264_paper_documents", Description: "Persistent paper documents with private ownership and anonymous edit links", Up: addPaperDocuments264, Down: func(db *sql.DB) error { return nil }},
		{Version: "265_owned_item_grants", Description: "Preserve existing item access for owned sheets separately from the public library", Up: AddOwnedItemGrants265, Down: RefuseOwnedItemGrants265Down},
		{Version: "266_paper_document_trash", Description: "Recoverable deletion of owned paper sheets", Up: addPaperDocumentTrash266, Down: refusePaperDocumentTrash266Down},
		{Version: "267_content_entity_authorship", Description: "Authorship on all library entities for owner editing", Up: addContentEntityAuthorship267, Down: refuseContentEntityAuthorship267Down},
		{Version: "268_account_admin_status", Description: "Persistent administrator status granted only by server-side password verification", Up: addAccountAdminStatus268, Down: refuseAccountAdminStatus268Down},
		{Version: "269_restore_certified_guard_projection", Description: "Restore certified support guard to the versioned metadata projection after later content migrations", Up: alignCertifiedMetadataProjection, Down: func(db *sql.DB) error { return nil }},
		{Version: "270_readable_catalog_metadata", Description: "Readable spell, feat, action, and effect text, English names, and classified sources", Up: applyReadableCatalog270, Down: func(db *sql.DB) error { return nil }},
		{Version: "271_readable_catalog_local_variants", Description: "Format prior local feat prose and fill English labels omitted by snapshot preimage guards", Up: applyReadableCatalog271, Down: func(db *sql.DB) error { return nil }},
		{Version: "272_readable_catalog_compatibility", Description: "Fill empty English labels and shorten remaining historical feat descriptions", Up: applyReadableCatalog272, Down: func(db *sql.DB) error { return nil }},
		{Version: "273_urvin_run", Description: "Urvin route saves, mode definitions, aura effects and guardians", Up: addUrvinRun273, Down: func(db *sql.DB) error { return fmt.Errorf("Urvin saves and entities must be retained") }},
		{Version: manualContentReviewMigrationVersion, Description: "Archive certification, unlock library mechanics and reset manual review statuses", Up: enableManualContentReview274, Down: func(db *sql.DB) error { return nil }},
		{Version: "275_seed_recommended_spell_choices", Description: "Forge spell recommendation defaults for caster classes", Up: seedRecommendedSpellChoices, Down: removeRecommendedSpellChoices},
		{Version: "276_reusable_run_sources", Description: "Allow independent run copies of a reusable source character", Up: allowReusableRunSources276, Down: func(db *sql.DB) error { return fmt.Errorf("Existing independent run copies must be retained") }},
		{Version: partialNarrativeReviewMigrationVersion, Description: "Add partial narrative review with partially verified mechanics without resetting saved assessments", Up: extendManualContentReview277, Down: func(db *sql.DB) error { return fmt.Errorf("Existing manual review statuses must be retained") }},
		{Version: catalogMechanics278Version, Description: "Apply guarded catalog mechanics and explicit audit assessments atomically", Up: applyCatalogMechanics278, Down: func(db *sql.DB) error {
			return fmt.Errorf("Catalog audit rollback requires a reviewed inverse manifest")
		}},
		{Version: catalogCompletion279Version, Description: "Complete guarded item mechanics and manual review assessments from the audited production snapshot", Up: applyCatalogCompletion279, Down: func(db *sql.DB) error {
			return fmt.Errorf("Item completion rollback requires a reviewed inverse manifest")
		}},
		{Version: catalogVariants280Version, Description: "Add guarded spell/action variants and multi-target mechanics", Up: applyCatalogVariants280, Down: func(db *sql.DB) error {
			return fmt.Errorf("Catalog variants rollback requires a reviewed inverse manifest")
		}},
		{Version: "281_entity_references", Description: "Index mechanical library references and level-aware inverse links", Up: enableEntityReferences277, Down: func(db *sql.DB) error { return fmt.Errorf("Entity reference index must be retained") }},
		{Version: "282_effect_classification", Description: "Apply reviewed library effect categories without changing mechanics or manual review", Up: classifyLibraryEffects278, Down: refuseEffectClassification278Down},
		{Version: "283_explicit_reference_levels", Description: "Keep levels only on explicitly level-bound class and species references", Up: correctEntityReferenceLevels279, Down: func(db *sql.DB) error { return fmt.Errorf("Explicit reference levels must be retained") }},
		{Version: "284_entity_reference_coverage", Description: "Index current formula, item and variant references and reject ambiguous aliases", Up: expandEntityReferenceCoverage284, Down: func(db *sql.DB) error { return fmt.Errorf("Mechanical reference coverage must be retained") }},
		{Version: "285_production_effect_classification", Description: "Review new production effects and classify the spell-bond by its mechanical source", Up: classifyProductionEffects285, Down: refuseEffectClassification285Down},
		{Version: "286_combat_animation_metadata", Description: "Separate 2D animation profiles and authored entity bindings from immutable rules", Up: createCombatAnimation286, Down: func(db *sql.DB) error {
			return fmt.Errorf("Animation profiles and entity assignments must be retained")
		}},
		{Version: "287_combat_animation_coverage", Description: "Assign reviewed monster attacks, first-level spells and breath areas without overriding custom presentation", Up: expandCombatAnimation287, Down: func(db *sql.DB) error { return fmt.Errorf("Reviewed animation assignments must be retained") }},
		{Version: "288_force_animation_palette", Description: "Render authored force animations and their circles in red while preserving custom presentation", Up: updateForceAnimation288, Down: func(db *sql.DB) error { return fmt.Errorf("Force animation palette must be retained") }},
		{Version: "289_selected_combat_audio", Description: "Install approved sound recordings and phase assignments while retaining custom entity presentation", Up: installSelectedAudio289, Down: func(db *sql.DB) error {
			return fmt.Errorf("Approved audio recordings and assignments must be retained")
		}},
		{Version: "290_critical_weapon_animations", Description: "Add data-owned critical weapon variants without changing entity bindings or custom presentation", Up: addCriticalWeaponAnimations290, Down: func(db *sql.DB) error { return fmt.Errorf("Critical weapon animation profiles must be retained") }},
		{Version: "291_expanded_fantasy_music", Description: "Replace the 17 short menu, run and map themes with approved extended compositions", Up: installExpandedMusic291, Down: func(db *sql.DB) error { return fmt.Errorf("Approved extended music must be retained") }},
		{Version: "292_critical_spell_animations", Description: "Add data-owned critical beam and spell projectile variants while preserving custom presentation", Up: addCriticalSpellAnimations292, Down: func(db *sql.DB) error { return fmt.Errorf("Critical spell animation profiles must be retained") }},
		{Version: combatSpellRepairs293Version, Description: "Repair four guarded combat spells, archive previous mechanics and invalidate manual review without changing combat history", Up: applyCombatSpellRepairs293, Down: func(db *sql.DB) error {
			return fmt.Errorf("Combat spell repair rollback requires a reviewed inverse manifest and retained archive")
		}},
		{Version: resourceDeclarations294Version, Description: "Declare stable ability resource bindings and register data-owned resource metadata while retaining generic spell free uses and saved charges", Up: applyResourceDeclarations294, Down: func(db *sql.DB) error {
			return fmt.Errorf("Resource declarations and retained preimages require a reviewed inverse migration")
		}},
		{Version: spellGrantRefs295Version, Description: "Repair reviewed spell grant references and access labels while preserving resource pool identities and historical snapshots", Up: repairSpellGrantReferences295, Down: func(db *sql.DB) error {
			return fmt.Errorf("Spell grant reference rollback requires a reviewed inverse manifest and retained archive")
		}},
		{Version: spellGrantAbilities296Version, Description: "Declare source-owned spell grant casting abilities from guarded class metadata without changing historical snapshots", Up: repairSpellGrantReferences296, Down: func(db *sql.DB) error {
			return fmt.Errorf("Spell grant ability rollback requires a reviewed inverse manifest and retained archive")
		}},
		{Version: genericSpellFreeuses297Version, Description: "Retain generic spell free uses and archive unshipped per-spell resource declarations without changing saved charges or historical receipts", Up: retainGenericSpellFreeuses297, Down: func(db *sql.DB) error {
			return fmt.Errorf("Generic spell free-use rollback requires a reviewed inverse manifest and retained archive")
		}},
		{Version: compactReceipts298Version, Description: "Add opt-in immutable compressed receipt storage; retain all historical responses and the dual reader", Up: addCompactReceipts298, Down: func(db *sql.DB) error {
			return fmt.Errorf("Disable the compact writer and retain the dual reader; compressed receipts cannot be dropped")
		}},
		{Version: frozenCatalogs299Version, Description: "Store new frozen initialization catalogs by owner-scoped immutable identity; retain legacy inline catalogs", Up: addFrozenCatalogs299, Down: func(db *sql.DB) error {
			return fmt.Errorf("Disable new catalog pins and retain the reader; referenced immutable catalogs cannot be removed")
		}},
		{Version: "300_image_jobs", Description: "Persist owned image jobs and uncertain paid outcomes", Up: addImageJobs300, Down: func(db *sql.DB) error {
			return fmt.Errorf("Disable image job admission; retain jobs and their outcomes for reconciliation")
		}},
		// Здесь можно добавлять новые миграции
		{Version: "301_character_lifecycle", Description: "Remove owned characters and runs from live collections while retaining historical identities", Up: addCharacterLifecycle301, Down: func(db *sql.DB) error {
			return fmt.Errorf("Deleted identities and historical references must be retained")
		}},
		{Version: "307_catalog_presentation", Description: "Add presentation metadata columns and retained catalog application preimages without altering existing rows", Up: addCatalogPresentation307, Down: func(db *sql.DB) error { return fmt.Errorf("Presentation rollback requires retained source preimages") }},
		{Version: "308_handouts", Description: "Persist printable handouts with ownership and revision protection", Up: addHandouts308, Down: func(db *sql.DB) error { return fmt.Errorf("Handout documents must be retained") }},
		{Version: "309_catalog_versions", Description: "Record revisions of editable catalog content", Up: addCatalogVersions309, Down: func(db *sql.DB) error { return fmt.Errorf("Catalog revisions must be retained") }},
		{Version: "310_scenario_spells", Description: "Record application of reviewed concentration and recipient corrections", Up: addScenarioSpells310, Down: func(db *sql.DB) error { return fmt.Errorf("Catalog migration receipts must be retained") }},
		{Version: "311_private_copies", Description: "Private account copies for library, handouts, sheet and laboratory", Up: addPrivateCopies311, Down: func(db *sql.DB) error { return fmt.Errorf("Private account copies must be retained") }},
	}
}

func pinTacticalBasicActionTargets(db *sql.DB) error {
	const targeting = `{
		"domain":"actor","actor_targets":false,"shape":"self",
		"min_targets":0,"max_targets":1,"range_ft":0,
		"requires_line_of_sight":false,"allowed_relations":["self"]
	}`
	if _, err := db.Exec(`
		UPDATE actions
		SET mechanics = jsonb_set(COALESCE(mechanics, '{}'::jsonb), '{targeting}', $1::jsonb, true),
			updated_at = NOW()
		WHERE card_number IN ('action_basic_dash', 'action_basic_disengage', 'action_basic_dodge')
		  AND deleted_at IS NULL
		  AND COALESCE(mechanics->'targeting', 'null'::jsonb) IS DISTINCT FROM $1::jsonb
	`, targeting); err != nil {
		return fmt.Errorf("pin tactical basic action targeting: %w", err)
	}
	return nil
}

func createDataDrivenMonsters(db *sql.DB) error {
	if _, err := db.Exec(`
		CREATE TABLE IF NOT EXISTS monsters (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			slug VARCHAR(100) UNIQUE NOT NULL,
			name VARCHAR(255) NOT NULL,
			name_en VARCHAR(255),
			description TEXT NOT NULL DEFAULT '',
			size VARCHAR(30) NOT NULL DEFAULT 'medium',
			creature_type VARCHAR(100) NOT NULL DEFAULT 'humanoid',
			alignment VARCHAR(100) NOT NULL DEFAULT '',
			challenge_rating VARCHAR(20) NOT NULL DEFAULT '0',
			armor_class INTEGER NOT NULL DEFAULT 10 CHECK (armor_class > 0),
			max_hp INTEGER NOT NULL DEFAULT 1 CHECK (max_hp > 0),
			speed INTEGER NOT NULL DEFAULT 30 CHECK (speed > 0),
			initiative_bonus INTEGER NOT NULL DEFAULT 0,
			proficiency_bonus INTEGER NOT NULL DEFAULT 2 CHECK (proficiency_bonus > 0),
			abilities JSONB NOT NULL DEFAULT '{}'::jsonb,
			action_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
			effect_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
			ai JSONB NOT NULL DEFAULT '{"strategy":"melee_chase"}'::jsonb,
			token_url TEXT NOT NULL DEFAULT '',
			token_storage_id VARCHAR(255) NOT NULL DEFAULT '',
			source VARCHAR(255) NOT NULL DEFAULT '',
			support JSONB,
			created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
			deleted_at TIMESTAMP WITH TIME ZONE
		);
		CREATE INDEX IF NOT EXISTS idx_monsters_name ON monsters USING gin(to_tsvector('russian', name));
		CREATE INDEX IF NOT EXISTS idx_monsters_deleted_at ON monsters(deleted_at);
		DROP TRIGGER IF EXISTS update_monsters_updated_at ON monsters;
		CREATE TRIGGER update_monsters_updated_at
			BEFORE UPDATE ON monsters
			FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
	`); err != nil {
		return fmt.Errorf("failed to create monsters table: %w", err)
	}

	type seededAction struct {
		id, cardNumber, name, nameEn, description string
		mechanics                                 map[string]interface{}
	}
	attack := func(ability, die, damageType string) map[string]interface{} {
		return map[string]interface{}{
			"interaction": map[string]interface{}{"intent": "harmful"},
			"activation": map[string]interface{}{
				"mode": "active",
				"cost": []interface{}{map[string]interface{}{"resource": "action", "amount": 1}},
			},
			"targeting": map[string]interface{}{
				"domain": "actor", "actor_targets": true, "shape": "single",
				"min_targets": 1, "max_targets": 1, "range_ft": 5,
				"requires_line_of_sight": true,
				"allowed_relations":      []interface{}{"enemy"},
			},
			"effects": []interface{}{map[string]interface{}{
				"resolution": "attack_roll", "ability": ability, "attack_kind": "weapon_melee", "vs": "ac",
				"on_hit": []interface{}{map[string]interface{}{
					"kind": "damage", "dice": die, "ability": ability, "type": damageType,
				}},
			}},
		}
	}
	actions := []seededAction{
		{"b1000000-0000-4000-8000-000000000001", "MONSTER-ACTION-GOBLIN-SCIMITAR", "Скимитар", "Scimitar", "Рукопашная атака гоблина-воина.", attack("dex", "1d6", "slashing")},
		{"b1000000-0000-4000-8000-000000000002", "MONSTER-ACTION-GOBLIN-DAGGER", "Кинжал", "Dagger", "Рукопашная атака гоблина-прислужника.", attack("dex", "1d4", "piercing")},
		{"b1000000-0000-4000-8000-000000000003", "MONSTER-ACTION-WOLF-BITE", "Укус", "Bite", "Рукопашная атака волка. Эффект опрокидывания вынесен за границы первой версии.", attack("str", "1d6", "piercing")},
	}
	for index := range actions {
		action := &actions[index]
		mechanics, err := json.Marshal(action.mechanics)
		if err != nil {
			return fmt.Errorf("failed to encode %s mechanics: %w", action.cardNumber, err)
		}
		if _, err := db.Exec(`
			INSERT INTO actions (
				id, name, name_en, description, rarity, card_number, resource,
				mechanics, action_type, type, author, source, created_at, updated_at
			) VALUES ($1,$2,$3,$4,'common',$5,'action',$6::jsonb,'base_action','monster','System','SRD 5.2.1',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
			ON CONFLICT (card_number) DO NOTHING
		`, action.id, action.name, action.nameEn, action.description, action.cardNumber, string(mechanics)); err != nil {
			return fmt.Errorf("failed to seed monster action %s: %w", action.cardNumber, err)
		}
		if err := db.QueryRow(`SELECT id::text FROM actions WHERE card_number = $1 AND deleted_at IS NULL`, action.cardNumber).
			Scan(&action.id); err != nil {
			return fmt.Errorf("resolve seeded monster action %s: %w", action.cardNumber, err)
		}
	}

	support, err := json.Marshal(map[string]interface{}{
		"status":                "verified_partial",
		"certification_version": "solo-combat-v1",
		"note":                  "Проверены компиляция stat block, инициатива, движение ИИ и рукопашная атака.",
		"limitations":           []string{"Особые черты и вторичные эффекты атак пока не моделируются"},
		"test_coverage": map[string]interface{}{
			"schema_version": 1, "scope": "solo-combat-v1", "required": 4, "passed": 4, "percent": 100,
		},
		"mechanics_locked": false,
	})
	if err != nil {
		return err
	}

	type seededMonster struct {
		id, slug, name, nameEn, description, size, creatureType, alignment, cr string
		ac, hp, speed, initiative, proficiency                                 int
		abilities                                                              map[string]int
		actionID                                                               string
	}
	monsters := []seededMonster{
		{"c1000000-0000-4000-8000-000000000001", "goblin-warrior", "Гоблин-воин", "Goblin Warrior", "Маленький гоблиноид, вооружённый скимитаром.", "small", "fey (goblinoid)", "neutral evil", "1/4", 15, 10, 30, 2, 2, map[string]int{"str": 8, "dex": 15, "con": 10, "int": 10, "wis": 8, "cha": 8}, actions[0].id},
		{"c1000000-0000-4000-8000-000000000002", "goblin-minion", "Гоблин-прислужник", "Goblin Minion", "Простой противник ближнего боя с кинжалом.", "small", "fey (goblinoid)", "neutral evil", "1/8", 12, 7, 30, 2, 2, map[string]int{"str": 8, "dex": 15, "con": 10, "int": 10, "wis": 8, "cha": 8}, actions[1].id},
		{"c1000000-0000-4000-8000-000000000003", "wolf", "Волк", "Wolf", "Быстрый зверь, преследующий ближайшего противника.", "medium", "beast", "unaligned", "1/4", 12, 11, 40, 2, 2, map[string]int{"str": 14, "dex": 15, "con": 12, "int": 3, "wis": 12, "cha": 6}, actions[2].id},
	}
	for _, monster := range monsters {
		abilities, err := json.Marshal(monster.abilities)
		if err != nil {
			return err
		}
		actionIDs, _ := json.Marshal([]string{monster.actionID})
		if _, err := db.Exec(`
			INSERT INTO monsters (
				id, slug, name, name_en, description, size, creature_type, alignment,
				challenge_rating, armor_class, max_hp, speed, initiative_bonus,
				proficiency_bonus, abilities, action_ids, effect_ids, ai, source, support
			) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::jsonb,'[]'::jsonb,
				'{"strategy":"melee_chase","preferred_range_ft":5}'::jsonb,'SRD 5.2.1',$17::jsonb)
			ON CONFLICT (slug) DO NOTHING
		`, monster.id, monster.slug, monster.name, monster.nameEn, monster.description,
			monster.size, monster.creatureType, monster.alignment, monster.cr, monster.ac,
			monster.hp, monster.speed, monster.initiative, monster.proficiency,
			string(abilities), string(actionIDs), string(support)); err != nil {
			return fmt.Errorf("failed to seed monster %s: %w", monster.slug, err)
		}
	}
	return nil
}

func addCharacterSystemMetadata(db *sql.DB) error {
	_, err := db.Exec(`
		ALTER TABLE characters_v3
			ADD COLUMN IF NOT EXISTS system_id VARCHAR(100) NOT NULL DEFAULT 'dnd5e-2024',
			ADD COLUMN IF NOT EXISTS ruleset_version VARCHAR(100) NOT NULL DEFAULT '2024',
			ADD COLUMN IF NOT EXISTS character_type VARCHAR(30) NOT NULL DEFAULT 'free',
			ADD COLUMN IF NOT EXISTS character_schema_version INTEGER NOT NULL DEFAULT 1;

		ALTER TABLE characters_v3
			DROP CONSTRAINT IF EXISTS characters_v3_character_type_check;
		ALTER TABLE characters_v3
			ADD CONSTRAINT characters_v3_character_type_check
			CHECK (character_type IN ('free', 'campaign', 'dungeon_crawl'));

		CREATE OR REPLACE FUNCTION prevent_character_system_change()
		RETURNS TRIGGER AS $$
		BEGIN
			IF NEW.system_id IS DISTINCT FROM OLD.system_id THEN
				RAISE EXCEPTION 'system_id существующего персонажа нельзя изменить'
					USING ERRCODE = 'check_violation';
			END IF;
			RETURN NEW;
		END;
		$$ LANGUAGE plpgsql;

		DROP TRIGGER IF EXISTS prevent_characters_v3_system_change ON characters_v3;
		CREATE TRIGGER prevent_characters_v3_system_change
			BEFORE UPDATE OF system_id ON characters_v3
			FOR EACH ROW
			EXECUTE FUNCTION prevent_character_system_change();
	`)
	return err
}

func removeCharacterSystemMetadata(db *sql.DB) error {
	_, err := db.Exec(`
		DROP TRIGGER IF EXISTS prevent_characters_v3_system_change ON characters_v3;
		DROP FUNCTION IF EXISTS prevent_character_system_change();
		ALTER TABLE characters_v3
			DROP CONSTRAINT IF EXISTS characters_v3_character_type_check,
			DROP COLUMN IF EXISTS character_schema_version,
			DROP COLUMN IF EXISTS character_type,
			DROP COLUMN IF EXISTS ruleset_version,
			DROP COLUMN IF EXISTS system_id;
	`)
	return err
}

var supportCertifiedTables = []string{
	"cards", "actions", "effects", "spells",
	"feats", "backgrounds", "races", "classes",
}

func addContentSupportCertification(db *sql.DB) error {
	if _, err := db.Exec(`
		CREATE OR REPLACE FUNCTION invalidate_content_support()
		RETURNS TRIGGER AS $$
		BEGIN
			-- updated_at меняется техническим trigger-ом и не является содержимым.
			-- Если изменилось что-либо кроме support/updated_at, прежняя
			-- certification больше не относится к записи.
			IF (to_jsonb(NEW) - 'support' - 'updated_at')
				IS DISTINCT FROM
			   (to_jsonb(OLD) - 'support' - 'updated_at') THEN
				NEW.support = NULL;
			END IF;
			RETURN NEW;
		END;
		$$ LANGUAGE plpgsql
	`); err != nil {
		return fmt.Errorf("failed to create support invalidation function: %w", err)
	}

	for _, table := range supportCertifiedTables {
		if _, err := db.Exec(fmt.Sprintf(
			"ALTER TABLE %s ADD COLUMN IF NOT EXISTS support JSONB", table,
		)); err != nil {
			return fmt.Errorf("failed to add %s.support: %w", table, err)
		}
		trigger := fmt.Sprintf("invalidate_%s_support", table)
		queries := []string{
			fmt.Sprintf("DROP TRIGGER IF EXISTS %s ON %s", trigger, table),
			fmt.Sprintf(`
				CREATE TRIGGER %s
				BEFORE UPDATE ON %s
				FOR EACH ROW
				EXECUTE FUNCTION invalidate_content_support()
			`, trigger, table),
		}
		for _, query := range queries {
			if _, err := db.Exec(query); err != nil {
				return fmt.Errorf("failed to configure %s support trigger: %w", table, err)
			}
		}
	}
	return nil
}

func removeContentSupportCertification(db *sql.DB) error {
	for _, table := range supportCertifiedTables {
		trigger := fmt.Sprintf("invalidate_%s_support", table)
		if _, err := db.Exec(fmt.Sprintf("DROP TRIGGER IF EXISTS %s ON %s", trigger, table)); err != nil {
			return fmt.Errorf("failed to drop %s support trigger: %w", table, err)
		}
		if _, err := db.Exec(fmt.Sprintf(
			"ALTER TABLE %s DROP COLUMN IF EXISTS support", table,
		)); err != nil {
			return fmt.Errorf("failed to drop %s.support: %w", table, err)
		}
	}
	_, err := db.Exec("DROP FUNCTION IF EXISTS invalidate_content_support()")
	return err
}

func addCharacterManualEntities(db *sql.DB) error {
	_, err := db.Exec(`
		ALTER TABLE characters_v3
			ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '',
			ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '',
			ADD COLUMN IF NOT EXISTS action_ids JSONB DEFAULT '[]'::jsonb,
			ADD COLUMN IF NOT EXISTS effect_ids JSONB DEFAULT '[]'::jsonb,
			ADD COLUMN IF NOT EXISTS resource_ids JSONB DEFAULT '[]'::jsonb
	`)
	return err
}

func removeCharacterManualEntities(db *sql.DB) error {
	_, err := db.Exec(`
		ALTER TABLE characters_v3
			DROP COLUMN IF EXISTS description,
			DROP COLUMN IF EXISTS notes,
			DROP COLUMN IF EXISTS action_ids,
			DROP COLUMN IF EXISTS effect_ids,
			DROP COLUMN IF EXISTS resource_ids
	`)
	return err
}

// featSlotCardNumbers — эффекты-пикеры «Получение черты» (по одному на ASI-уровень) и эффект
// выбора ASI. См. scripts/content/seed-asi-feats.mjs.
const featSlotCardNumbers = `('pf_1','pf_2','pf_3','pf_4','pf_5','pf_6','pf_7','asi_ability_choice')`

// restoreFeatSlotEffects — снимает soft-delete со слотов-пикеров черт.
//
// Предыстория: слоты выглядят дубликатами (механика у всех семи идентична), и чистка
// контента 2026-07-15 удалила pf_2..pf_7 + asi_ability_choice. На деле слоты — несущая
// конструкция: id слота служит instanceKey (assemble.collectFeatChoiceRefs), который разводит
// ключи вложенных выборов повторяемых черт между уровнями. После удаления 51 ссылка в
// level_progression всех 12 классов повисла в пустоту, и черты на 8/12/16/19 не выдавались.
//
// Удаление было мягким (gorm.DeletedAt), поэтому строки живы вместе с исходными UUID —
// снятие deleted_at чинит все ссылки без правки классов. Пересоздать их через API было бы
// нельзя: effects.card_number держит ОБЫЧНЫЙ uniqueIndex (не частичный `WHERE deleted_at IS
// NULL`, как idx_cards_card_number_active у карт), поэтому soft-удалённая строка навсегда
// занимает свой card_number.
func restoreFeatSlotEffects(db *sql.DB) error {
	res, err := db.Exec(`UPDATE effects SET deleted_at = NULL
		WHERE deleted_at IS NOT NULL AND card_number IN ` + featSlotCardNumbers)
	if err != nil {
		return fmt.Errorf("restoreFeatSlotEffects: %w", err)
	}
	n, _ := res.RowsAffected()
	log.Printf("restoreFeatSlotEffects: восстановлено слотов-пикеров черт: %d", n)
	return nil
}

func unrestoreFeatSlotEffects(db *sql.DB) error {
	_, err := db.Exec(`UPDATE effects SET deleted_at = CURRENT_TIMESTAMP
		WHERE deleted_at IS NULL AND card_number IN ` + featSlotCardNumbers)
	return err
}

// addCharacterCurrentEncounter — nullable-колонка связи персонажа с текущим боем.
func expandCardRarities(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards DROP CONSTRAINT IF EXISTS cards_rarity_check",
		"ALTER TABLE cards ADD CONSTRAINT cards_rarity_check CHECK (rarity IN ('common', 'uncommon', 'rare', 'very_rare', 'artifact', 'relic', 'custom'))",
	}
	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("expandCardRarities: failed query %q: %w", query, err)
		}
	}
	return nil
}

func contractCardRarities(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards DROP CONSTRAINT IF EXISTS cards_rarity_check",
		"ALTER TABLE cards ADD CONSTRAINT cards_rarity_check CHECK (rarity IN ('common', 'uncommon', 'rare', 'very_rare', 'artifact'))",
	}
	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("contractCardRarities: failed query %q: %w", query, err)
		}
	}
	return nil
}

func addCharacterCurrentEncounter(db *sql.DB) error {
	if _, err := db.Exec("ALTER TABLE characters_v3 ADD COLUMN IF NOT EXISTS current_encounter_id UUID"); err != nil {
		return fmt.Errorf("addCharacterCurrentEncounter: %w", err)
	}
	return nil
}

// createEncounterTables — таблицы боя и его append-only журнала (см. models_encounter.go).
func createEncounterTables(db *sql.DB) error {
	queries := []string{
		`CREATE TABLE IF NOT EXISTS encounters (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			name VARCHAR(255) NOT NULL DEFAULT 'Бой',
			owner_user_id UUID NOT NULL,
			member_user_ids JSONB,
			state JSONB,
			seq BIGINT NOT NULL DEFAULT 0,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
		)`,
		`CREATE TABLE IF NOT EXISTS encounter_events (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			encounter_id UUID NOT NULL,
			seq BIGINT NOT NULL,
			payload JSONB,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
		)`,
		"CREATE INDEX IF NOT EXISTS idx_encounter_events_enc_seq ON encounter_events(encounter_id, seq)",
		"CREATE INDEX IF NOT EXISTS idx_encounters_owner ON encounters(owner_user_id)",
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("createEncounterTables: %w", err)
		}
	}
	return nil
}

func dropEncounterTables(db *sql.DB) error {
	for _, q := range []string{"DROP TABLE IF EXISTS encounter_events", "DROP TABLE IF EXISTS encounters"} {
		if _, err := db.Exec(q); err != nil {
			return err
		}
	}
	return nil
}

// addEffectsRepeatable добавляет колонку repeatable к effects (по образцу feats.repeatable).
func addEffectsRepeatable(db *sql.DB) error {
	_, err := db.Exec("ALTER TABLE effects ADD COLUMN IF NOT EXISTS repeatable BOOLEAN DEFAULT false")
	return err
}

// widenActionsActionTypeCheck расширяет CHECK actions_action_type_check, добавляя
// species_ability (тип действия «Умение вида»). Раньше энум был 3-значным, и сохранение
// действия с новым типом падало 500. Значения синхронны с фронтом ACTION_TYPE_OPTIONS.
func widenActionsActionTypeCheck(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE actions DROP CONSTRAINT IF EXISTS actions_action_type_check",
		"ALTER TABLE actions ADD CONSTRAINT actions_action_type_check CHECK (action_type IN ('base_action', 'class_feature', 'item_property', 'species_ability'))",
	}
	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// restoreActionsActionTypeCheck возвращает исходный 3-значный CHECK. Откат сработает лишь
// если ни у одного действия нет action_type='species_ability' на этот момент.
func restoreActionsActionTypeCheck(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE actions DROP CONSTRAINT IF EXISTS actions_action_type_check",
		"ALTER TABLE actions ADD CONSTRAINT actions_action_type_check CHECK (action_type IN ('base_action', 'class_feature', 'item_property'))",
	}
	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// cardDamageTypeCheckValues — все 13 типов урона (физические + стихийные). Единый
// источник — frontend/src/utils/damageTypes.ts и Go-функция IsValidDamageType.
const cardDamageTypeCheckValues = "'bludgeoning', 'piercing', 'slashing', 'acid', 'cold', 'fire', 'force', 'lightning', 'necrotic', 'poison', 'psychic', 'radiant', 'thunder'"

// widenCardsDamageTypeCheck расширяет устаревший CHECK cards_damage_type_check,
// который разрешал только физические типы (slashing/piercing/bludgeoning). Из-за него
// сохранение предмета со стихийным основным уроном (флакон кислоты, алхимический огонь)
// падало с 500. Теперь damage_type принимает все 13 типов урона либо NULL.
func widenCardsDamageTypeCheck(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards DROP CONSTRAINT IF EXISTS cards_damage_type_check",
		fmt.Sprintf("ALTER TABLE cards ADD CONSTRAINT cards_damage_type_check CHECK (damage_type IN (%s) OR damage_type IS NULL)", cardDamageTypeCheckValues),
	}
	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// restoreCardsDamageTypeCheck возвращает исходный узкий CHECK (только физические типы).
// Откат сработает лишь если в damage_type нет стихийных значений на этот момент.
func restoreCardsDamageTypeCheck(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards DROP CONSTRAINT IF EXISTS cards_damage_type_check",
		"ALTER TABLE cards ADD CONSTRAINT cards_damage_type_check CHECK (damage_type IN ('slashing', 'piercing', 'bludgeoning') OR damage_type IS NULL)",
	}
	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// createConceptsTable заводит справочник «понятий» (глоссарий): пояснения, которые не
// выражаются отдельной сущностью (напр. «Спасбросок»). Понятие = slug + name + описание
// + иконка; на него ссылаются из текстов ([[label|concept:slug]]). Аналог переменных.
func createConceptsTable(db *sql.DB) error {
	queries := []string{
		`CREATE TABLE IF NOT EXISTS concepts (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			concept_id VARCHAR(100) UNIQUE NOT NULL,
			name VARCHAR(255) NOT NULL,
			description TEXT,
			image_url TEXT,
			sort_order INT DEFAULT 0,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			deleted_at TIMESTAMP WITH TIME ZONE
		)`,
		"CREATE INDEX IF NOT EXISTS idx_concepts_concept_id ON concepts(concept_id)",
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("createConceptsTable: %w", err)
		}
	}
	return nil
}

// fixDashDisengageActions чистит дубли Рывок/Отход (ручные action_dash/disengage +
// нарративные action_basic_* из миграции 068) и заводит канонические базовые действия:
// Рывок — реальный модификатор +Скорость до начала следующего хода (движок применяет
// speed-модификаторы активных эффектов); Отход — нарративный. Оба type='basic', без uses.
func fixDashDisengageActions(db *sql.DB) error {
	del := `DELETE FROM actions WHERE card_number IN ('action_dash','action_disengage','action_basic_dash','action_basic_disengage')`
	if _, err := db.Exec(del); err != nil {
		return fmt.Errorf("fixDashDisengageActions: cleanup: %w", err)
	}

	type basicAction struct {
		cardNumber  string
		name        string
		imageURL    string
		description string
		mechanics   string
	}
	rows := []basicAction{
		{
			cardNumber:  "action_basic_dash",
			name:        "Рывок",
			imageURL:    "/icons/actions/dash.png",
			description: "Дополнительное перемещение, равное вашей Скорости, до начала вашего следующего хода.",
			mechanics:   `{"name":"Рывок","activation":{"cost":[{"resource":"action"}],"mode":"active"},"effects":[{"resolution":"auto","result":[{"kind":"modifier","applies_to":{"roll":"speed"},"op":"add","value":"character_speed","duration":{"type":"until_start_of_next_turn"}}]}],"targeting":{"shape":"self"}}`,
		},
		{
			cardNumber:  "action_basic_disengage",
			name:        "Отход",
			imageURL:    "/icons/actions/disengage.png",
			description: "До начала вашего следующего хода ваше перемещение не провоцирует атаки.",
			mechanics:   `{"name":"Отход","activation":{"cost":[{"resource":"action"}],"mode":"active"},"effects":[{"resolution":"auto","result":[{"kind":"narrative","description":"Ваше перемещение не провоцирует атаки до начала следующего хода."}]}],"targeting":{"shape":"self"}}`,
		},
	}

	const q = `
		INSERT INTO actions (name, description, image_url, rarity, card_number, action_type, type, resource, mechanics, author, source)
		VALUES ($1, $2, $3, 'common', $4, 'base_action', 'basic', '', $5::jsonb, 'System', 'PHB 2024')
		ON CONFLICT (card_number) DO NOTHING`
	for _, r := range rows {
		if _, err := db.Exec(q, r.name, r.description, r.imageURL, r.cardNumber, r.mechanics); err != nil {
			return fmt.Errorf("fixDashDisengageActions: seed %s: %w", r.cardNumber, err)
		}
	}
	return nil
}

// addCardEnchantBonus заводит числовой магический бонус оружия (+N к броскам атаки и
// урона). Раньше «+1» жил только в имени карты («Молот мороза +1»); движок читает поле
// первым, а разбор имени оставлен запасным путём. Бэкфилл — разовый разбор имени.
func addCardEnchantBonus(db *sql.DB) error {
	if _, err := db.Exec("ALTER TABLE cards ADD COLUMN IF NOT EXISTS enchant_bonus INT"); err != nil {
		return fmt.Errorf("addCardEnchantBonus: add column: %w", err)
	}
	// Бэкфилл: у оружия с «+N» в имени выставить enchant_bonus = N (первое вхождение).
	const q = `
		UPDATE cards
		SET enchant_bonus = CAST((regexp_match(name, '\+([0-9]+)'))[1] AS INT)
		WHERE type = 'weapon' AND enchant_bonus IS NULL AND name ~ '\+[0-9]+'`
	if _, err := db.Exec(q); err != nil {
		return fmt.Errorf("addCardEnchantBonus: backfill: %w", err)
	}
	return nil
}

// seedDashDisengageActions добавляет базовые действия Рывок и Отход. У движка пока нет
// модели перемещения/провокаций, поэтому эффекты — декларативный текст (как у Уклонения
// он auto). Идемпотентно: ON CONFLICT (card_number) ничего не делает.
func seedDashDisengageActions(db *sql.DB) error {
	type basicAction struct {
		cardNumber  string
		name        string
		imageURL    string
		description string
		mechanics   string
	}
	rows := []basicAction{
		{
			cardNumber:  "action_basic_dash",
			name:        "Рывок",
			imageURL:    "/icons/actions/dash.png",
			description: "Дополнительное перемещение, равное вашей Скорости, до конца этого хода.",
			mechanics:   `{"name":"Рывок","activation":{"cost":[{"resource":"action"}],"mode":"active"},"effects":[{"resolution":"auto","result":[{"kind":"narrative","description":"Дополнительное перемещение, равное вашей Скорости, до конца хода."}]}],"targeting":{"shape":"self"}}`,
		},
		{
			cardNumber:  "action_basic_disengage",
			name:        "Отход",
			imageURL:    "/icons/actions/disengage.png",
			description: "До конца этого хода ваше перемещение не провоцирует атаки.",
			mechanics:   `{"name":"Отход","activation":{"cost":[{"resource":"action"}],"mode":"active"},"effects":[{"resolution":"auto","result":[{"kind":"narrative","description":"Ваше перемещение не провоцирует атаки до конца хода."}]}],"targeting":{"shape":"self"}}`,
		},
	}

	const q = `
		INSERT INTO actions (name, description, image_url, rarity, card_number, action_type, type, resource, mechanics, author, source)
		VALUES ($1, $2, $3, 'common', $4, 'base_action', 'basic', '', $5::jsonb, 'System', 'PHB 2024')
		ON CONFLICT (card_number) DO NOTHING`

	for _, r := range rows {
		if _, err := db.Exec(q, r.name, r.description, r.imageURL, r.cardNumber, r.mechanics); err != nil {
			return fmt.Errorf("failed to seed basic action %s: %w", r.cardNumber, err)
		}
	}
	return nil
}

// dropSpellLegacyFields — снять с заклинаний легаси-поля детекции атаки/спасброска.
// Источник истины теперь — mechanics (parseMechanicsStats на фронте).
func dropSpellLegacyFields(db *sql.DB) error {
	for _, c := range []string{"attack_roll", "saving_throw", "save_types"} {
		if _, err := db.Exec("ALTER TABLE spells DROP COLUMN IF EXISTS " + c); err != nil {
			return fmt.Errorf("dropSpellLegacyFields: %w", err)
		}
	}
	return nil
}

// createVariablesTable заводит справочник переменных. Переменная сама по себе —
// name + type + default_value; конкретные значения задают ЭФФЕКТЫ (см.
// docs/variables.md). Сидим определения; значения по уровню ставят эффекты классов.
func createVariablesTable(db *sql.DB) error {
	queries := []string{
		`CREATE TABLE IF NOT EXISTS variables (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			variable_id VARCHAR(100) UNIQUE NOT NULL,
			name VARCHAR(255) NOT NULL,
			description TEXT,
			var_type VARCHAR(20) DEFAULT 'number',
			default_value VARCHAR(100),
			image_url TEXT,
			sort_order INT DEFAULT 0,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			deleted_at TIMESTAMP WITH TIME ZONE
		)`,
		"CREATE INDEX IF NOT EXISTS idx_variables_variable_id ON variables(variable_id)",
		`INSERT INTO variables (variable_id, name, description, var_type, default_value, sort_order)
		 VALUES
			('martial_arts_die', 'Кость боевых искусств', 'Кость безоружных ударов и приёмов монаха. Значение задаёт монах (1 ур. d6, далее растёт).', 'dice', '1d6', 10),
			('rage_damage_modifier', 'Бонус урона Ярости', 'Доп. урон рукопашных атак Силой в Ярости. Значение задаёт варвар (1 ур. 2, далее растёт).', 'number', '2', 20),
			('bardic_inspiration_die', 'Кость Вдохновения барда', 'Кость Вдохновения барда. Значение задаёт бард (1 ур. d6, далее растёт).', 'dice', '1d6', 30),
			('superiority_die', 'Кость превосходства', 'Кость приёмов Мастера боя. Значение задаёт подкласс (3 ур. d8, далее растёт).', 'dice', '1d8', 40),
			('superiority_dice_count', 'Число костей превосходства', 'Сколько костей превосходства доступно Мастеру боя. Значение задаёт подкласс.', 'number', '4', 41)
		 ON CONFLICT (variable_id) DO UPDATE SET
			name = EXCLUDED.name, description = EXCLUDED.description, var_type = EXCLUDED.var_type,
			default_value = EXCLUDED.default_value, sort_order = EXCLUDED.sort_order, updated_at = NOW()`,
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("createVariablesTable: %w", err)
		}
	}
	return nil
}

// createConditionsTable заводит справочник состояний (фаза D). Правило состояния —
// данные (data: self/projected-модификаторы + note), а не хардкод в движке. Сидим 13
// состояний PHB 2024 — те же self-модификаторы, что были в conditions.ts.
func createConditionsTable(db *sql.DB) error {
	queries := []string{
		`CREATE TABLE IF NOT EXISTS conditions (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			condition_id VARCHAR(100) UNIQUE NOT NULL,
			name VARCHAR(255) NOT NULL,
			description TEXT,
			data JSONB,
			image_url TEXT,
			sort_order INT DEFAULT 0,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			deleted_at TIMESTAMP WITH TIME ZONE
		)`,
		"CREATE INDEX IF NOT EXISTS idx_conditions_condition_id ON conditions(condition_id)",
		`INSERT INTO conditions (condition_id, name, data, sort_order) VALUES
			('blinded','Ослеплён','{"modifiers":[{"applies_to":{"roll":"attack"},"op":"disadvantage"}],"note":"Атаки по вам — с преимуществом; вы проваливаете проверки, требующие зрения."}'::jsonb,10),
			('charmed','Очарован','{"modifiers":[],"note":"Нельзя атаковать очаровавшего; у него преимущество на социальные проверки против вас."}'::jsonb,20),
			('deafened','Оглохший','{"modifiers":[],"note":"Вы проваливаете проверки, требующие слуха."}'::jsonb,30),
			('frightened','Испуган','{"modifiers":[{"applies_to":{"roll":"attack"},"op":"disadvantage"},{"applies_to":{"roll":"ability_check"},"op":"disadvantage"}],"note":"Помеха, пока источник страха в поле зрения; нельзя приближаться к нему."}'::jsonb,40),
			('grappled','Схвачен','{"modifiers":[{"applies_to":{"roll":"attack"},"op":"disadvantage"}],"note":"Скорость 0; помеха на атаки по всем, кроме схватившего."}'::jsonb,50),
			('incapacitated','Недееспособен','{"modifiers":[],"note":"Нет действий/бонусных действий/реакций; концентрация прервана; помеха на инициативу."}'::jsonb,60),
			('invisible','Невидим','{"modifiers":[{"applies_to":{"roll":"attack"},"op":"advantage"}],"note":"Преимущество на инициативу; атаки по вам — с помехой."}'::jsonb,70),
			('paralyzed','Парализован','{"modifiers":[],"note":"Недееспособен; провал спасбросков СИЛ/ЛВК; атаки по вам с преимуществом, вблизи — крит."}'::jsonb,80),
			('poisoned','Отравлен','{"modifiers":[{"applies_to":{"roll":"attack"},"op":"disadvantage"},{"applies_to":{"roll":"ability_check"},"op":"disadvantage"}]}'::jsonb,90),
			('prone','Распластан','{"modifiers":[{"applies_to":{"roll":"attack"},"op":"disadvantage"}],"note":"Атаки по вам вблизи — с преимуществом, издалека — с помехой. Встать — половина скорости."}'::jsonb,100),
			('restrained','Опутан','{"modifiers":[{"applies_to":{"roll":"attack"},"op":"disadvantage"},{"applies_to":{"roll":"saving_throw","filter":{"ability":"dex"}},"op":"disadvantage"}],"note":"Скорость 0; атаки по вам — с преимуществом."}'::jsonb,110),
			('stunned','Ошеломлён','{"modifiers":[],"note":"Недееспособен; провал спасбросков СИЛ/ЛВК; атаки по вам — с преимуществом."}'::jsonb,120),
			('unconscious','Без сознания','{"modifiers":[],"note":"Недееспособен, распластан; провал СИЛ/ЛВК; атаки по вам с преимуществом, вблизи — крит."}'::jsonb,130)
		 ON CONFLICT (condition_id) DO UPDATE SET
			name = EXCLUDED.name, data = EXCLUDED.data, sort_order = EXCLUDED.sort_order, updated_at = NOW()`,
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("createConditionsTable: %w", err)
		}
	}
	return nil
}

// conditionsAsEffects — унификация: состояние теперь ЭФФЕКТ (effect_type='condition') со
// scoped-модификаторами в mechanics (scope:'self' — на носителя, scope:'target' — проекция
// на атакующего, «преимущество атак по носителю» как ДАННЫЕ). Таблица conditions снимается.
func conditionsAsEffects(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE effects DROP CONSTRAINT IF EXISTS effects_effect_type_check",
		fmt.Sprintf("ALTER TABLE effects ADD CONSTRAINT effects_effect_type_check CHECK (effect_type IN (%s))", effectTypeCheckValues),
		`INSERT INTO effects (name, description, card_number, effect_type, rarity, mechanics) VALUES
			('Ослеплён','Вы проваливаете проверки, требующие зрения.','COND-blinded','condition','common','{"effects":[{"resolution":"auto","result":[{"kind":"modifier","applies_to":{"roll":"attack"},"op":"disadvantage"},{"kind":"modifier","applies_to":{"roll":"attack"},"op":"advantage","scope":"target"}]}]}'::jsonb),
			('Очарован','Нельзя атаковать очаровавшего; у него преимущество на социальные проверки против вас.','COND-charmed','condition','common','{"effects":[{"resolution":"auto","result":[]}]}'::jsonb),
			('Оглохший','Вы проваливаете проверки, требующие слуха.','COND-deafened','condition','common','{"effects":[{"resolution":"auto","result":[]}]}'::jsonb),
			('Испуган','Помеха, пока источник страха в поле зрения; нельзя приближаться к нему.','COND-frightened','condition','common','{"effects":[{"resolution":"auto","result":[{"kind":"modifier","applies_to":{"roll":"attack"},"op":"disadvantage"},{"kind":"modifier","applies_to":{"roll":"ability_check"},"op":"disadvantage"}]}]}'::jsonb),
			('Схвачен','Скорость 0; помеха на атаки по всем, кроме схватившего.','COND-grappled','condition','common','{"effects":[{"resolution":"auto","result":[{"kind":"modifier","applies_to":{"roll":"attack"},"op":"disadvantage"},{"kind":"modifier","applies_to":{"roll":"speed"},"op":"set","value":"0"}]}]}'::jsonb),
			('Недееспособен','Нет действий/бонусных действий/реакций; концентрация прервана; помеха на инициативу.','COND-incapacitated','condition','common','{"effects":[{"resolution":"auto","result":[{"kind":"modifier","applies_to":{"roll":"initiative"},"op":"disadvantage"},{"kind":"modifier","applies_to":{"roll":"action"},"op":"deny"},{"kind":"modifier","applies_to":{"roll":"bonus_action"},"op":"deny"},{"kind":"modifier","applies_to":{"roll":"reaction"},"op":"deny"},{"kind":"modifier","applies_to":{"roll":"concentration"},"op":"deny"}]}]}'::jsonb),
			('Невидим','Преимущество на инициативу.','COND-invisible','condition','common','{"effects":[{"resolution":"auto","result":[{"kind":"modifier","applies_to":{"roll":"attack"},"op":"advantage"},{"kind":"modifier","applies_to":{"roll":"attack"},"op":"disadvantage","scope":"target"},{"kind":"modifier","applies_to":{"roll":"initiative"},"op":"advantage"}]}]}'::jsonb),
			('Парализован','Недееспособен; провал спасбросков СИЛ/ЛВК; атаки по вам вблизи — крит.','COND-paralyzed','condition','common','{"effects":[{"resolution":"auto","result":[{"kind":"modifier","applies_to":{"roll":"attack"},"op":"advantage","scope":"target"},{"kind":"modifier","applies_to":{"roll":"speed"},"op":"set","value":"0"},{"kind":"modifier","applies_to":{"roll":"saving_throw","filter":{"ability":"str"}},"op":"auto_fail"},{"kind":"modifier","applies_to":{"roll":"saving_throw","filter":{"ability":"dex"}},"op":"auto_fail"},{"kind":"modifier","applies_to":{"roll":"attack"},"op":"auto_crit","scope":"target","range":"melee"}]}],"includes":["incapacitated"]}'::jsonb),
			('Отравлен','','COND-poisoned','condition','common','{"effects":[{"resolution":"auto","result":[{"kind":"modifier","applies_to":{"roll":"attack"},"op":"disadvantage"},{"kind":"modifier","applies_to":{"roll":"ability_check"},"op":"disadvantage"}]}]}'::jsonb),
			('Распластан','Атаки по вам вблизи — с преимуществом, издалека — с помехой (зависит от дальности). Встать — половина скорости.','COND-prone','condition','common','{"effects":[{"resolution":"auto","result":[{"kind":"modifier","applies_to":{"roll":"attack"},"op":"disadvantage"},{"kind":"modifier","applies_to":{"roll":"attack"},"op":"advantage","scope":"target","range":"melee"},{"kind":"modifier","applies_to":{"roll":"attack"},"op":"disadvantage","scope":"target","range":"ranged"}]}]}'::jsonb),
			('Опутан','Скорость 0.','COND-restrained','condition','common','{"effects":[{"resolution":"auto","result":[{"kind":"modifier","applies_to":{"roll":"attack"},"op":"disadvantage"},{"kind":"modifier","applies_to":{"roll":"saving_throw","filter":{"ability":"dex"}},"op":"disadvantage"},{"kind":"modifier","applies_to":{"roll":"attack"},"op":"advantage","scope":"target"},{"kind":"modifier","applies_to":{"roll":"speed"},"op":"set","value":"0"}]}]}'::jsonb),
			('Ошеломлён','Недееспособен; провал спасбросков СИЛ/ЛВК.','COND-stunned','condition','common','{"effects":[{"resolution":"auto","result":[{"kind":"modifier","applies_to":{"roll":"attack"},"op":"advantage","scope":"target"},{"kind":"modifier","applies_to":{"roll":"saving_throw","filter":{"ability":"str"}},"op":"auto_fail"},{"kind":"modifier","applies_to":{"roll":"saving_throw","filter":{"ability":"dex"}},"op":"auto_fail"}]}],"includes":["incapacitated"]}'::jsonb),
			('Без сознания','Недееспособен, распластан; провал СИЛ/ЛВК; атаки по вам вблизи — крит.','COND-unconscious','condition','common','{"effects":[{"resolution":"auto","result":[]}],"includes":["prone","paralyzed"],"leaves":["prone"]}'::jsonb)
		 ON CONFLICT (card_number) DO UPDATE SET
			name=EXCLUDED.name, description=EXCLUDED.description, effect_type=EXCLUDED.effect_type, mechanics=EXCLUDED.mechanics`,
		"DROP TABLE IF EXISTS conditions CASCADE",
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("conditionsAsEffects: %w", err)
		}
	}
	return nil
}

// seedBasicActions заводит базовые боевые действия PHB как обычные редактируемые
// сущности Action (type='basic'), чтобы владелец мог менять их текст/иконку/механику
// без перевыкатки. Идемпотентно: ON CONFLICT (card_number) ничего не делает.
func seedBasicActions(db *sql.DB) error {
	type basicAction struct {
		cardNumber  string
		name        string
		imageURL    string
		description string
		mechanics   string
	}
	rows := []basicAction{
		{
			cardNumber:  "action_basic_unarmed",
			name:        "Безоружный удар",
			imageURL:    "/icons/actions/unarmed_strike.png",
			description: "Атака кулаком, ногой, головой и т.п. Урон: 1 + модификатор Силы (дробящий); альтернативно можно Схватить или Толкнуть цель.",
			mechanics:   `{"name":"Безоружный удар","activation":{"cost":[{"resource":"action"}],"mode":"active"},"effects":[{"ability":"str","attack_kind":"unarmed","resolution":"attack_roll","vs":"ac","on_hit":[{"amount":"1 + str","kind":"damage","type":"bludgeoning"}]}],"targeting":{"filter":"enemy","range":"5 feet","shape":"single"}}`,
		},
		{
			cardNumber:  "action_basic_weapon",
			name:        "Рукопашная атака оружием",
			imageURL:    "/icons/actions/weapon_attack.png",
			description: "Атака надетым оружием в рукопашном режиме. Боеприпасы не требуются и не расходуются.",
			mechanics:   `{"name":"Рукопашная атака оружием","activation":{"cost":[{"resource":"action"}],"mode":"active"},"effects":[{"ability":"auto","attack_kind":"weapon_melee","resolution":"attack_roll","vs":"ac","on_hit":[{"ability":"auto","dice":"weapon","kind":"damage","type":"weapon"}]}],"targeting":{"filter":"enemy","range":"weapon","shape":"single"}}`,
		},
		{
			cardNumber:  "action_basic_weapon_ranged",
			name:        "Дальнобойная атака оружием",
			imageURL:    "/icons/actions/ranged_weapon_attack.png",
			description: "Атака надетым оружием в дальнобойном режиме. Боеприпас расходуется только если он объявлен профилем оружия.",
			mechanics:   `{"name":"Дальнобойная атака оружием","activation":{"cost":[{"resource":"action"},{"resource":"equipped_weapon_ammo","amount":1}],"mode":"active"},"effects":[{"ability":"auto","attack_kind":"weapon_ranged","resolution":"attack_roll","vs":"ac","on_hit":[{"ability":"auto","dice":"weapon","kind":"damage","type":"weapon"}]}],"targeting":{"filter":"enemy","range":"weapon","shape":"single"}}`,
		},
		{
			cardNumber:  "action_basic_offhand",
			name:        "Атака второй рукой",
			imageURL:    "/icons/actions/offhand_attack.png",
			description: "Бой двумя оружиями: бонусным действием атаковать вторым лёгким оружием в другой руке. Без модификатора характеристики к урону (если нет соответствующей черты).",
			mechanics:   `{"name":"Атака второй рукой","activation":{"cost":[{"resource":"bonus_action"}],"mode":"active"},"effects":[{"ability":"auto","attack_kind":"weapon_melee","resolution":"attack_roll","vs":"ac","tags":["off_hand","two_weapon"],"on_hit":[{"ability":"none","dice":"weapon","kind":"damage","type":"weapon"}]}],"targeting":{"filter":"enemy","range":"weapon","shape":"single"}}`,
		},
		{
			cardNumber:  "action_basic_dodge",
			name:        "Уклонение",
			imageURL:    "/icons/actions/dodge.png",
			description: "До начала следующего хода атаки по вам совершаются с помехой, а спасброски Ловкости — с преимуществом (если вы видите атакующего и не обездвижены).",
			mechanics:   `{"name":"Уклонение","activation":{"cost":[{"resource":"action"}],"mode":"active"},"effects":[{"resolution":"auto","result":[{"kind":"modifier","applies_to":{"roll":"attack","filter":{"against":"self"}},"op":"disadvantage","duration":{"type":"until_start_of_next_turn"}},{"kind":"modifier","applies_to":{"roll":"saving_throw","filter":{"ability":"dex"}},"op":"advantage","duration":{"type":"until_start_of_next_turn"}}]}],"targeting":{"shape":"self"}}`,
		},
	}

	const q = `
		INSERT INTO actions (name, description, image_url, rarity, card_number, action_type, type, resource, mechanics, author, source)
		VALUES ($1, $2, $3, 'common', $4, 'base_action', 'basic', '', $5::jsonb, 'System', 'PHB 2024')
		ON CONFLICT (card_number) DO NOTHING`

	for _, r := range rows {
		if _, err := db.Exec(q, r.name, r.description, r.imageURL, r.cardNumber, r.mechanics); err != nil {
			return fmt.Errorf("failed to seed basic action %s: %w", r.cardNumber, err)
		}
	}
	return nil
}

// addClassEquipmentOptions добавляет классам варианты стартового снаряжения
// {option_a,option_b,option_c} по образцу equipment_options предысторий.
func addClassEquipmentOptions(db *sql.DB) error {
	if _, err := db.Exec("ALTER TABLE classes ADD COLUMN IF NOT EXISTS equipment_options JSONB"); err != nil {
		return fmt.Errorf("addClassEquipmentOptions: %w", err)
	}
	return nil
}

// addClassSubclasses добавляет классам поля подкласса по паттерну подвидов рас.
func addClassSubclasses(db *sql.DB) error {
	stmts := []string{
		"ALTER TABLE classes ADD COLUMN IF NOT EXISTS is_subclass BOOLEAN DEFAULT false",
		"ALTER TABLE classes ADD COLUMN IF NOT EXISTS parent_class_id UUID",
		"CREATE INDEX IF NOT EXISTS idx_classes_parent ON classes(parent_class_id)",
		"ALTER TABLE classes ADD COLUMN IF NOT EXISTS subclass_level INT DEFAULT 3",
		"ALTER TABLE classes ADD COLUMN IF NOT EXISTS related_effects JSONB",
		"ALTER TABLE classes ADD COLUMN IF NOT EXISTS related_actions JSONB",
	}
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			return fmt.Errorf("addClassSubclasses: %w", err)
		}
	}
	return nil
}

// addResourceSpentImage добавляет ресурсам изображение потраченного заряда.
func addResourceSpentImage(db *sql.DB) error {
	if _, err := db.Exec("ALTER TABLE resources ADD COLUMN IF NOT EXISTS image_url_spent TEXT"); err != nil {
		return fmt.Errorf("addResourceSpentImage: %w", err)
	}
	return nil
}

// addCardMechanics добавляет предметам унифицированную механику.
func addCardMechanics(db *sql.DB) error {
	if _, err := db.Exec("ALTER TABLE cards ADD COLUMN IF NOT EXISTS mechanics JSONB"); err != nil {
		return fmt.Errorf("addCardMechanics: %w", err)
	}
	return nil
}

// addSpellMechanics добавляет заклинаниям унифицированную механику (как у effects/actions).
func addSpellMechanics(db *sql.DB) error {
	if _, err := db.Exec("ALTER TABLE spells ADD COLUMN IF NOT EXISTS mechanics JSONB"); err != nil {
		return fmt.Errorf("addSpellMechanics: %w", err)
	}
	return nil
}

// addClassRecommendedAbilities добавляет классам оптимальный point-buy расклад характеристик.
func addClassRecommendedAbilities(db *sql.DB) error {
	if _, err := db.Exec("ALTER TABLE classes ADD COLUMN IF NOT EXISTS recommended_abilities JSONB"); err != nil {
		return fmt.Errorf("addClassRecommendedAbilities: %w", err)
	}
	return nil
}

// addSubraceLevel добавляет виду уровень, на котором выбирается подвид (по умолчанию 1).
func addSubraceLevel(db *sql.DB) error {
	if _, err := db.Exec("ALTER TABLE races ADD COLUMN IF NOT EXISTS subrace_level INT DEFAULT 1"); err != nil {
		return fmt.Errorf("addSubraceLevel: %w", err)
	}
	return nil
}

// migrateLegacySubraces превращает legacy-подвиды (choice source:subfeature внутри
// эффекта вида) в самостоятельные виды-подвиды (is_subrace + parent_race_id) с
// эффектом, несущим те же гранты (level_gate сохраняется). Идемпотентна:
// эффект родителя правится последним, вставки — ON CONFLICT.
func migrateLegacySubraces(db *sql.DB) error {
	targets := []struct {
		parentCard string
		effectCard string
		choiceID   string
		level      int
	}{
		{"RACE-0004", "RE-elf-4", "elf_lineage", 1},
		{"RACE-0005", "RE-gnome-3", "gnome_lineage", 1},
		{"RACE-0009", "RE-tiefling-3", "fiendish_legacy", 1},
		{"RACE-0010", "RE-aasimar-5", "celestial_revelation", 3},
		{"RACE-0011", "RE-goliath-1", "giant_ancestry", 1},
	}
	for _, t := range targets {
		if err := migrateOneLineage(db, t.parentCard, t.effectCard, t.choiceID, t.level); err != nil {
			return fmt.Errorf("migrateLegacySubraces %s: %w", t.parentCard, err)
		}
	}
	return nil
}

func choiceItems(node map[string]interface{}) []interface{} {
	opts, _ := node["options"].(map[string]interface{})
	if opts == nil {
		return nil
	}
	items, _ := opts["items"].([]interface{})
	return items
}

func migrateOneLineage(db *sql.DB, parentCard, effectCard, choiceID string, level int) error {
	var parentID string
	err := db.QueryRow("SELECT id FROM races WHERE card_number=$1 AND deleted_at IS NULL", parentCard).Scan(&parentID)
	if err == sql.ErrNoRows {
		return nil // нет данных (свежая/локальная БД) — пропускаем
	}
	if err != nil {
		return err
	}
	if _, err := db.Exec("UPDATE races SET subrace_level=$1 WHERE id=$2", level, parentID); err != nil {
		return err
	}

	var effectID string
	var mechRaw []byte
	err = db.QueryRow("SELECT id, mechanics FROM effects WHERE card_number=$1 AND deleted_at IS NULL", effectCard).Scan(&effectID, &mechRaw)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}
	var mech map[string]interface{}
	if err := json.Unmarshal(mechRaw, &mech); err != nil {
		return nil // не разобрать — пропускаем
	}

	effList, _ := mech["effects"].([]interface{})
	newEff := make([]interface{}, 0, len(effList))
	var items []interface{}
	found := false
	for _, raw := range effList {
		node, _ := raw.(map[string]interface{})
		if node == nil {
			newEff = append(newEff, raw)
			continue
		}
		if node["kind"] == "choice" && node["id"] == choiceID {
			items = choiceItems(node)
			found = true
			continue // вырезаем choice
		}
		if node["resolution"] == "auto" {
			res, _ := node["result"].([]interface{})
			newRes := make([]interface{}, 0, len(res))
			for _, pr := range res {
				p, _ := pr.(map[string]interface{})
				if p != nil && p["kind"] == "choice" && p["id"] == choiceID {
					items = choiceItems(p)
					found = true
					continue
				}
				newRes = append(newRes, pr)
			}
			node["result"] = newRes
		}
		newEff = append(newEff, node)
	}
	if !found {
		return nil // уже мигрировано
	}

	// Создаём подвиды ДО правки родительского эффекта (идемпотентность/устойчивость).
	for _, it := range items {
		item, _ := it.(map[string]interface{})
		if item == nil {
			continue
		}
		subID, _ := item["id"].(string)
		subName, _ := item["name"].(string)
		grants, _ := item["grants"].([]interface{})
		if subID == "" {
			continue
		}
		if grants == nil {
			grants = []interface{}{}
		}
		subMech := map[string]interface{}{
			"activation": map[string]interface{}{"mode": "passive"},
			"effects": []interface{}{
				map[string]interface{}{"resolution": "auto", "result": grants},
			},
		}
		subMechJSON, _ := json.Marshal(subMech)

		var subEffectID string
		err := db.QueryRow(`INSERT INTO effects (name, description, card_number, effect_type, rarity, mechanics)
			VALUES ($1,$2,$3,'species_ability','common',$4)
			ON CONFLICT (card_number) DO UPDATE SET mechanics=EXCLUDED.mechanics
			RETURNING id`, subName, subName, "RE-sub-"+subID, subMechJSON).Scan(&subEffectID)
		if err != nil {
			return err
		}
		relJSON, _ := json.Marshal([]string{subEffectID})
		if _, err := db.Exec(`INSERT INTO races (name, description, card_number, rarity, is_subrace, parent_race_id, subrace_level, related_effects)
			VALUES ($1,$2,$3,'common', true, $4, 1, $5)
			ON CONFLICT (card_number) DO UPDATE SET parent_race_id=EXCLUDED.parent_race_id, related_effects=EXCLUDED.related_effects, is_subrace=true`,
			subName, subName, "sub-"+subID, parentID, relJSON); err != nil {
			return err
		}
	}

	mech["effects"] = newEff
	newMechJSON, _ := json.Marshal(mech)
	if _, err := db.Exec("UPDATE effects SET mechanics=$1 WHERE id=$2", newMechJSON, effectID); err != nil {
		return err
	}
	return nil
}

// seedElfSubraceContent заполняет описание и черты подвидов «Дроу» и «Лесной эльф»
// по образцу «Высший эльф» (PHB 2024). Идемпотентна.
func seedElfSubraceContent(db *sql.DB) error {
	type subraceContent struct {
		cardNumber  string
		description string
		traits      []map[string]string
		effectDesc  string
	}
	entries := []subraceContent{
		{
			cardNumber:  "sub-drow",
			description: "Дроу обычно обитают в Подземье, и оно сформировало их магию. Некоторые дроу избегают Подземья, но всё равно несут его магию в себе.",
			effectDesc:  "Магия подвида дроу: расширенное тёмное зрение и заклинания Подземья.",
			traits: []map[string]string{
				{
					"name":        "Пляшущие огоньки",
					"description": "Дальность вашего тёмного зрения увеличивается до 120 футов. Вы также узнаёте заговор __Пляшущие огоньки__.",
				},
				{
					"name":        "Огонь фей",
					"description": "На 3-ем уровне вы узнаёте заклинание __Огонь фей__. Вы можете использовать его один раз до Долгого отдыха.",
				},
				{
					"name":        "Тьма",
					"description": "На 5-ом уровне вы узнаёте заклинание __Тьма__. Вы можете использовать его один раз до Долгого отдыха.",
				},
			},
		},
		{
			cardNumber:  "sub-wood_elf",
			description: "Лесные эльфы носят в себе магию первобытных лесов. Их также называют дикими, зелёными или лесными эльфами.",
			effectDesc:  "Магия подвида лесного эльфа: повышенная скорость и следопытские заклинания.",
			traits: []map[string]string{
				{
					"name":        "Лесная стремительность",
					"description": "Ваша скорость передвижения увеличивается до 35 футов. Вы также узнаёте заговор __Друидизм__.",
				},
				{
					"name":        "Скороход",
					"description": "На 3-ем уровне вы узнаёте заклинание __Скороход__. Вы можете использовать его один раз до Долгого отдыха.",
				},
				{
					"name":        "Бесследное передвижение",
					"description": "На 5-ом уровне вы узнаёте заклинание __Бесследное передвижение__. Вы можете использовать его один раз до Долгого отдыха.",
				},
			},
		},
	}
	for _, e := range entries {
		traitsJSON, err := json.Marshal(e.traits)
		if err != nil {
			return fmt.Errorf("seedElfSubraceContent %s traits: %w", e.cardNumber, err)
		}
		res, err := db.Exec(
			`UPDATE races SET description=$1, traits=$2::jsonb WHERE card_number=$3 AND deleted_at IS NULL`,
			e.description, string(traitsJSON), e.cardNumber,
		)
		if err != nil {
			return fmt.Errorf("seedElfSubraceContent %s: %w", e.cardNumber, err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			continue // подвид ещё не создан — пропускаем
		}
		if _, err := db.Exec(
			`UPDATE effects SET description=$1 WHERE card_number=$2 AND deleted_at IS NULL`,
			e.effectDesc, "RE-"+e.cardNumber,
		); err != nil {
			return fmt.Errorf("seedElfSubraceContent effect %s: %w", e.cardNumber, err)
		}
	}
	return nil
}

// seedDragonbornSubraces создаёт 10 подвидов драконорождённого (PHB 2024).
// Каждый подвид: сопротивление типу урона + действие «Оружие дыхания» (общее).
// У родителя RACE-0008 убираются legacy lineages и переносимые на подвиды ссылки.
func seedDragonbornSubraces(db *sql.DB) error {
	var parentID string
	err := db.QueryRow("SELECT id FROM races WHERE card_number=$1 AND deleted_at IS NULL", "RACE-0008").Scan(&parentID)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}

	var breathActionID string
	err = db.QueryRow("SELECT id FROM actions WHERE card_number=$1 AND deleted_at IS NULL", "ACT-breath-weapon").Scan(&breathActionID)
	if err == sql.ErrNoRows {
		return nil // нет действия — пропускаем
	}
	if err != nil {
		return err
	}

	type ancestry struct {
		slug        string
		name        string
		description string
		damageType  string
		resistRu    string
		breathRu    string
	}
	entries := []ancestry{
		{"black", "Чёрный", "Ваши предки — чёрные драконы, чья магия связана с кислотой и разложением.", "acid", "кислоте", "Кислотное"},
		{"brass", "Латунный", "Ваши предки — латунные драконы пустынь, повелители огня и жары.", "fire", "огню", "Огненное"},
		{"bronze", "Бронзовый", "Ваши предки — бронзовые драконы морей, чья стихия — молния и шторм.", "lightning", "молнии", "Электрическое"},
		{"copper", "Медный", "Ваши предки — медные драконы холмов, хранители кислотных источников.", "acid", "кислоте", "Кислотное"},
		{"gold", "Золотой", "Ваши предки — золотые драконы, символы мудрости и пламени.", "fire", "огню", "Огненное"},
		{"green", "Зелёный", "Ваши предки — зелёные драконы лесов, чья магия отравлена и коварна.", "poison", "яду", "Ядовитое"},
		{"red", "Красный", "Ваши предки — красные драконы, повелители огня и сокровищ.", "fire", "огню", "Огненное"},
		{"silver", "Серебряный", "Ваши предки — серебряные драконы, стражи холодных вершин.", "cold", "холоду", "Холодное"},
		{"white", "Белый", "Ваши предки — белые драконы ледяных пустошей.", "cold", "холоду", "Холодное"},
		{"blue", "Синий", "Ваши предки — синие драконы пустынь, чья магия — молния и гром.", "lightning", "молнии", "Электрическое"},
	}

	for _, e := range entries {
		subMech := map[string]interface{}{
			"activation": map[string]interface{}{"mode": "passive"},
			"effects": []interface{}{
				map[string]interface{}{
					"resolution": "auto",
					"result": []interface{}{
						map[string]interface{}{
							"kind":        "resistance",
							"damage_type": e.damageType,
							"value":       "resistance",
						},
					},
				},
			},
		}
		subMechJSON, err := json.Marshal(subMech)
		if err != nil {
			return fmt.Errorf("seedDragonbornSubraces %s mechanics: %w", e.slug, err)
		}

		var subEffectID string
		effectName := "Сопротивление: " + e.name
		err = db.QueryRow(`INSERT INTO effects (name, description, card_number, effect_type, rarity, mechanics)
			VALUES ($1,$2,$3,'species_ability','common',$4)
			ON CONFLICT (card_number) DO UPDATE SET name=EXCLUDED.name, description=EXCLUDED.description, mechanics=EXCLUDED.mechanics
			RETURNING id`, effectName, "Сопротивление урону "+e.resistRu+".", "RE-sub-"+e.slug, subMechJSON).Scan(&subEffectID)
		if err != nil {
			return fmt.Errorf("seedDragonbornSubraces effect %s: %w", e.slug, err)
		}

		traits := []map[string]string{
			{
				"name":        "Оружие дыхания",
				"description": e.breathRu + " дыхание. Вы получаете способность __Оружие дыхания__ (число использований = бонус мастерства за Долгий отдых).",
			},
			{
				"name":        "Сопротивление урону",
				"description": "Вы обладаете сопротивлением урону " + e.resistRu + ".",
			},
		}
		traitsJSON, err := json.Marshal(traits)
		if err != nil {
			return fmt.Errorf("seedDragonbornSubraces %s traits: %w", e.slug, err)
		}

		relEffJSON, _ := json.Marshal([]string{subEffectID})
		relActJSON, _ := json.Marshal([]string{breathActionID})
		_, err = db.Exec(`INSERT INTO races (name, description, card_number, rarity, is_subrace, parent_race_id, subrace_level, related_effects, related_actions, traits)
			VALUES ($1,$2,$3,'common', true, $4, 1, $5, $6, $7)
			ON CONFLICT (card_number) DO UPDATE SET
				name=EXCLUDED.name,
				description=EXCLUDED.description,
				parent_race_id=EXCLUDED.parent_race_id,
				related_effects=EXCLUDED.related_effects,
				related_actions=EXCLUDED.related_actions,
				traits=EXCLUDED.traits,
				is_subrace=true`,
			e.name, e.description, "sub-"+e.slug, parentID, string(relEffJSON), string(relActJSON), string(traitsJSON))
		if err != nil {
			return fmt.Errorf("seedDragonbornSubraces race %s: %w", e.slug, err)
		}
	}

	if err := trimDragonbornParentRefs(db, parentID); err != nil {
		return err
	}
	if _, err := db.Exec(`UPDATE races SET subrace_level=1, lineages='[]'::jsonb WHERE id=$1`, parentID); err != nil {
		return fmt.Errorf("seedDragonbornSubraces parent: %w", err)
	}
	return nil
}

func trimDragonbornParentRefs(db *sql.DB, parentID string) error {
	excludeIDs := map[string]struct{}{}
	for _, cn := range []string{"RE-dragonborn-2", "RE-dragonborn-3"} {
		var id string
		err := db.QueryRow("SELECT id FROM effects WHERE card_number=$1 AND deleted_at IS NULL", cn).Scan(&id)
		if err == sql.ErrNoRows {
			continue
		}
		if err != nil {
			return err
		}
		excludeIDs[id] = struct{}{}
	}
	var breathID string
	err := db.QueryRow("SELECT id FROM actions WHERE card_number=$1 AND deleted_at IS NULL", "ACT-breath-weapon").Scan(&breathID)
	if err == nil {
		excludeIDs[breathID] = struct{}{}
	} else if err != sql.ErrNoRows {
		return err
	}

	var relEffRaw, relActRaw []byte
	if err := db.QueryRow("SELECT related_effects, related_actions FROM races WHERE id=$1", parentID).Scan(&relEffRaw, &relActRaw); err != nil {
		return err
	}

	filter := func(raw []byte) ([]byte, error) {
		if len(raw) == 0 {
			return []byte("[]"), nil
		}
		var ids []string
		if err := json.Unmarshal(raw, &ids); err != nil {
			return nil, err
		}
		out := make([]string, 0, len(ids))
		for _, id := range ids {
			if _, skip := excludeIDs[id]; !skip {
				out = append(out, id)
			}
		}
		return json.Marshal(out)
	}

	newEff, err := filter(relEffRaw)
	if err != nil {
		return err
	}
	newAct, err := filter(relActRaw)
	if err != nil {
		return err
	}
	_, err = db.Exec("UPDATE races SET related_effects=$1::jsonb, related_actions=$2::jsonb WHERE id=$3", string(newEff), string(newAct), parentID)
	return err
}

// addRaceSubrace добавляет видам флаг подвида и ссылку на родительский вид.
func addRaceSubrace(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE races ADD COLUMN IF NOT EXISTS is_subrace BOOLEAN DEFAULT false",
		"ALTER TABLE races ADD COLUMN IF NOT EXISTS parent_race_id UUID",
		"CREATE INDEX IF NOT EXISTS idx_races_parent ON races(parent_race_id)",
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("addRaceSubrace: %w", err)
		}
	}
	return nil
}

// addSpellResources добавляет заклинаниям список ресурсов (несколько одновременно).
func addSpellResources(db *sql.DB) error {
	if _, err := db.Exec("ALTER TABLE spells ADD COLUMN IF NOT EXISTS resources JSONB"); err != nil {
		return fmt.Errorf("addSpellResources: %w", err)
	}
	return nil
}

// addCharacterRuntimeFields — runtime-состояние персонажа v3 (фаза C1).
func addCharacterRuntimeFields(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE characters_v3 ADD COLUMN IF NOT EXISTS equipment JSONB DEFAULT '{}'::jsonb",
		"ALTER TABLE characters_v3 ADD COLUMN IF NOT EXISTS inventory_items JSONB DEFAULT '[]'::jsonb",
		"ALTER TABLE characters_v3 ADD COLUMN IF NOT EXISTS resources JSONB DEFAULT '{}'::jsonb",
		"ALTER TABLE characters_v3 ADD COLUMN IF NOT EXISTS max_resources JSONB DEFAULT '{}'::jsonb",
		"ALTER TABLE characters_v3 ADD COLUMN IF NOT EXISTS active_effects JSONB DEFAULT '[]'::jsonb",
		"ALTER TABLE characters_v3 ADD COLUMN IF NOT EXISTS turn_state JSONB DEFAULT '{}'::jsonb",
		"ALTER TABLE characters_v3 ADD COLUMN IF NOT EXISTS currency JSONB DEFAULT '{}'::jsonb",
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("addCharacterRuntimeFields: %w", err)
		}
	}
	return nil
}
func createCharacterEventsTable(db *sql.DB) error {
	queries := []string{
		`CREATE TABLE IF NOT EXISTS character_events (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			character_id UUID NOT NULL REFERENCES characters_v3(id) ON DELETE CASCADE,
			ts TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
			type VARCHAR(64) NOT NULL,
			payload JSONB NOT NULL,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
		)`,
		"CREATE INDEX IF NOT EXISTS idx_character_events_character_ts ON character_events(character_id, ts DESC)",
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("createCharacterEventsTable: %w", err)
		}
	}
	return nil
}

const effectTypeCheckValues = "'passive', 'conditional', 'triggered', 'species_ability', 'class_ability', 'feat_ability', 'item_effect', 'spell_effect', 'negative_effect', 'positive_effect', 'condition'"

func expandEffectTypes(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE effects DROP CONSTRAINT IF EXISTS effects_effect_type_check",
		fmt.Sprintf("ALTER TABLE effects ADD CONSTRAINT effects_effect_type_check CHECK (effect_type IN (%s))", effectTypeCheckValues),
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("expandEffectTypes: %w", err)
		}
	}
	return nil
}

func createResourcesTable(db *sql.DB) error {
	queries := []string{
		`CREATE TABLE IF NOT EXISTS resources (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			resource_id VARCHAR(100) UNIQUE NOT NULL,
			name VARCHAR(255) NOT NULL,
			description TEXT,
			category VARCHAR(50) DEFAULT 'character',
			image_url TEXT,
			recharge VARCHAR(50),
			sort_order INT DEFAULT 0,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			deleted_at TIMESTAMP WITH TIME ZONE
		)`,
		"CREATE INDEX IF NOT EXISTS idx_resources_resource_id ON resources(resource_id)",
		"CREATE INDEX IF NOT EXISTS idx_resources_category ON resources(category)",
		`INSERT INTO resources (resource_id, name, description, category, image_url, recharge, sort_order)
		 VALUES
			('action', 'Действие', 'Основное действие в ход.', 'action_cost', '/charges/main_action.png', 'per_turn', 10),
			('main_action', 'Основное действие', 'Основное действие в ход.', 'action_cost', '/charges/main_action.png', 'per_turn', 11),
			('bonus_action', 'Бонусное действие', 'Бонусное действие в ход.', 'action_cost', '/charges/bonus_action.png', 'per_turn', 20),
			('reaction', 'Реакция', 'Ответное действие до начала вашего следующего хода.', 'action_cost', '/charges/reaction_action.png', 'per_round', 30),
			('free_action', 'Свободное действие', 'Не тратит основной ресурс действия.', 'action_cost', '/charges/free_action.png', 'per_turn', 40),
			('rage_charge', 'Заряд ярости', 'Расходуется для входа в ярость.', 'class_resource', '/charges/rage_charge.png', 'long_rest', 100),
			('heroic_inspiration', 'Героическое вдохновение', 'Можно потратить для переброса.', 'character_resource', '/charges/main_action.png', 'long_rest', 110)
		 ON CONFLICT (resource_id) DO UPDATE SET
			name = EXCLUDED.name,
			description = EXCLUDED.description,
			category = EXCLUDED.category,
			image_url = EXCLUDED.image_url,
			recharge = EXCLUDED.recharge,
			sort_order = EXCLUDED.sort_order,
			updated_at = NOW()`,
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("createResourcesTable: %w", err)
		}
	}
	return nil
}

// updateWizardSpellChoices переводит заклинания волшебника на rule-driven choices.
func updateWizardSpellChoices(db *sql.DB) error {
	spellcastingMech := `{
		"activation": {"mode": "passive"},
		"effects": [
			{"resolution": "auto", "result": [
				{"kind": "narrative", "description": "Подготовка заклинаний из книги заклинаний. INT — характеристика заклинаний."}
			]},
			{
				"kind": "choice",
				"id": "wizard_cantrips",
				"prompt": "Выберите 3 заговора волшебника",
				"count": 3,
				"options": {"source": "spell", "filter": {"classes": ["wizard"], "levels": [0]}},
				"grant": {"kind": "grant_spell", "label": "cantrip"},
				"resolution": "on_acquire"
			},
			{
				"kind": "choice",
				"id": "wizard_spellbook_level_1",
				"prompt": "Выберите 6 заклинаний 1 уровня в книгу заклинаний",
				"count": 6,
				"options": {"source": "spell", "filter": {"classes": ["wizard"], "levels": [1]}},
				"grant": {"kind": "grant_spell", "label": "spellbook"},
				"resolution": "on_acquire"
			}
		]
	}`
	_, err := db.Exec(`
		UPDATE effects
		SET mechanics = $1::jsonb, updated_at = NOW()
		WHERE card_number = 'EFF-wizard-spellcasting' AND deleted_at IS NULL
	`, spellcastingMech)
	if err != nil {
		return fmt.Errorf("updateWizardSpellChoices: %w", err)
	}
	return nil
}

// addCharacterRuleStateFields добавляет снимок резолюции правил и быстрые derived-поля.
func addCharacterRuleStateFields(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE characters_v3 ADD COLUMN IF NOT EXISTS skill_expertise JSONB",
		"ALTER TABLE characters_v3 ADD COLUMN IF NOT EXISTS tool_expertise JSONB",
		"ALTER TABLE characters_v3 ADD COLUMN IF NOT EXISTS rule_state JSONB",
		"ALTER TABLE characters_v3 ADD COLUMN IF NOT EXISTS armor_class INT DEFAULT 10",
		"ALTER TABLE characters_v3 ADD COLUMN IF NOT EXISTS initiative_bonus INT DEFAULT 0",
		"ALTER TABLE characters_v3 ADD COLUMN IF NOT EXISTS passive_perception INT DEFAULT 10",
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("addCharacterRuleStateFields: %w", err)
		}
	}
	return nil
}

// addFeatRelatedAbilities добавляет привязку эффектов/действий к чертам (как у видов).
func addFeatRelatedAbilities(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE feats ADD COLUMN IF NOT EXISTS related_effects JSONB",
		"ALTER TABLE feats ADD COLUMN IF NOT EXISTS related_actions JSONB",
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("addFeatRelatedAbilities: %w", err)
		}
	}
	return nil
}

// createCharactersV3Table создаёт таблицу персонажей V3.
// Все массивы/объекты — JSONB (никогда text[]).
func createCharactersV3Table(db *sql.DB) error {
	queries := []string{
		`CREATE TABLE IF NOT EXISTS characters_v3 (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			user_id UUID NOT NULL,
			group_id UUID,
			name VARCHAR(255) NOT NULL,
			avatar_url TEXT,
			race_id UUID,
			lineage_id VARCHAR(100),
			class_id UUID,
			background_id UUID,
			level INT NOT NULL DEFAULT 1,
			feat_ids JSONB,
			spell_ids JSONB,
			abilities JSONB,
			skill_proficiencies JSONB,
			skill_expertise JSONB,
			saving_throw_proficiencies JSONB,
			tool_proficiencies JSONB,
			tool_expertise JSONB,
			languages JSONB,
			resolved_choices JSONB,
			rule_state JSONB,
			max_hp INT DEFAULT 0,
			current_hp INT DEFAULT 0,
			speed INT DEFAULT 30,
			proficiency_bonus INT DEFAULT 2,
			armor_class INT DEFAULT 10,
			initiative_bonus INT DEFAULT 0,
			passive_perception INT DEFAULT 10,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
		)`,
		"CREATE INDEX IF NOT EXISTS idx_characters_v3_user_id ON characters_v3(user_id)",
		"CREATE INDEX IF NOT EXISTS idx_characters_v3_created_at ON characters_v3(created_at DESC)",
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("createCharactersV3Table: %w", err)
		}
	}
	return nil
}

// createRacesTable создаёт таблицу видов (рас)
func createRacesTable(db *sql.DB) error {
	query := `
		CREATE TABLE IF NOT EXISTS races (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			name VARCHAR(255) NOT NULL,
			description TEXT NOT NULL,
			detailed_description TEXT,
			image_url TEXT,
			image_cloudinary_id VARCHAR(255),
			image_cloudinary_url TEXT,
			image_generated BOOLEAN DEFAULT false,
			image_generation_prompt TEXT,
			rarity VARCHAR(50) NOT NULL DEFAULT 'common',
			card_number VARCHAR(50) UNIQUE NOT NULL,
			creature_type VARCHAR(100),
			size VARCHAR(100),
			speed INTEGER,
			extra_speeds TEXT,
			darkvision INTEGER,
			traits JSONB,
			lineages JSONB,
			type VARCHAR(50),
			author VARCHAR(255) DEFAULT 'Admin',
			source VARCHAR(255),
			tags JSONB,
			is_extended BOOLEAN DEFAULT false,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			deleted_at TIMESTAMP WITH TIME ZONE
		)`
	if _, err := db.Exec(query); err != nil {
		return fmt.Errorf("failed to create races table: %w", err)
	}
	indexes := []string{
		"CREATE INDEX IF NOT EXISTS idx_races_card_number ON races(card_number)",
		"CREATE INDEX IF NOT EXISTS idx_races_created_at ON races(created_at DESC)",
		"CREATE INDEX IF NOT EXISTS idx_races_deleted_at ON races(deleted_at) WHERE deleted_at IS NOT NULL",
	}
	for _, q := range indexes {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("failed to create index for races: %w", err)
		}
	}
	return nil
}

func addMechanicsAndRaceAbilities(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE effects ADD COLUMN IF NOT EXISTS mechanics JSONB",
		"ALTER TABLE actions ADD COLUMN IF NOT EXISTS mechanics JSONB",
		"ALTER TABLE races ADD COLUMN IF NOT EXISTS related_effects JSONB",
		"ALTER TABLE races ADD COLUMN IF NOT EXISTS related_actions JSONB",
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("addMechanicsAndRaceAbilities: %w", err)
		}
	}
	return nil
}

func createClassesAndRaceProgression(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE races ADD COLUMN IF NOT EXISTS level_progression JSONB",
		`CREATE TABLE IF NOT EXISTS classes (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			name VARCHAR(255) NOT NULL,
			description TEXT NOT NULL,
			detailed_description TEXT,
			image_url TEXT,
			image_cloudinary_id VARCHAR(255),
			image_cloudinary_url TEXT,
			image_generated BOOLEAN DEFAULT false,
			image_generation_prompt TEXT,
			rarity VARCHAR(50) NOT NULL DEFAULT 'common',
			card_number VARCHAR(50) UNIQUE NOT NULL,
			hit_die VARCHAR(20),
			primary_abilities JSONB,
			saving_throws JSONB,
			armor_training JSONB,
			weapon_proficiencies JSONB,
			tool_proficiencies JSONB,
			skill_choices JSONB,
			starting_equipment JSONB,
			level_progression JSONB,
			resources JSONB,
			type VARCHAR(50),
			author VARCHAR(255) DEFAULT 'Admin',
			source VARCHAR(255),
			tags JSONB,
			is_extended BOOLEAN DEFAULT false,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			deleted_at TIMESTAMP WITH TIME ZONE
		)`,
		"CREATE INDEX IF NOT EXISTS idx_classes_card_number ON classes(card_number)",
		"CREATE INDEX IF NOT EXISTS idx_classes_created_at ON classes(created_at DESC)",
		"CREATE INDEX IF NOT EXISTS idx_classes_deleted_at ON classes(deleted_at) WHERE deleted_at IS NOT NULL",
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("createClassesAndRaceProgression: %w", err)
		}
	}
	return nil
}

// addCardPriceCurrency делает цену предмета дробной и добавляет валюту + флаг сокращения.
// Обратно совместимо: существующие int-цены конвертируются в numeric, валюта = NULL (трактуется как золото),
// price_abbreviated по умолчанию true (как было раньше).
func addCardPriceCurrency(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards ALTER COLUMN price TYPE NUMERIC USING price::numeric",
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS price_currency VARCHAR(20)",
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS price_abbreviated BOOLEAN DEFAULT true",
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("failed to execute '%s': %w", q, err)
		}
	}
	return nil
}

// addContainersAndBgEquipment добавляет поля контейнеров и варианты снаряжения предысторий
func addContainersAndBgEquipment(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS container_mode VARCHAR(20)",
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS contents JSONB",
		"ALTER TABLE backgrounds ADD COLUMN IF NOT EXISTS equipment_options JSONB",
	}
	for _, q := range queries {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("failed to execute '%s': %w", q, err)
		}
	}
	return nil
}

// createFeatsTable создает таблицу черт
func createFeatsTable(db *sql.DB) error {
	query := `
		CREATE TABLE IF NOT EXISTS feats (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			name VARCHAR(255) NOT NULL,
			description TEXT NOT NULL,
			detailed_description TEXT,
			image_url TEXT,
			image_cloudinary_id VARCHAR(255),
			image_cloudinary_url TEXT,
			image_generated BOOLEAN DEFAULT false,
			image_generation_prompt TEXT,
			rarity VARCHAR(50) NOT NULL DEFAULT 'common',
			card_number VARCHAR(50) UNIQUE NOT NULL,
			category VARCHAR(50) NOT NULL DEFAULT 'general',
			prerequisite TEXT,
			ability_increase JSONB,
			repeatable BOOLEAN DEFAULT false,
			type VARCHAR(50),
			author VARCHAR(255) DEFAULT 'Admin',
			source VARCHAR(255),
			tags JSONB,
			is_extended BOOLEAN DEFAULT false,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			deleted_at TIMESTAMP WITH TIME ZONE
		)`
	if _, err := db.Exec(query); err != nil {
		return fmt.Errorf("failed to create feats table: %w", err)
	}
	indexes := []string{
		"CREATE INDEX IF NOT EXISTS idx_feats_category ON feats(category)",
		"CREATE INDEX IF NOT EXISTS idx_feats_card_number ON feats(card_number)",
		"CREATE INDEX IF NOT EXISTS idx_feats_created_at ON feats(created_at DESC)",
		"CREATE INDEX IF NOT EXISTS idx_feats_deleted_at ON feats(deleted_at) WHERE deleted_at IS NOT NULL",
	}
	for _, q := range indexes {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("failed to create index for feats: %w", err)
		}
	}
	trigger := `
		DROP TRIGGER IF EXISTS update_feats_updated_at ON feats;
		CREATE TRIGGER update_feats_updated_at BEFORE UPDATE ON feats
			FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();`
	if _, err := db.Exec(trigger); err != nil {
		return fmt.Errorf("failed to create trigger for feats: %w", err)
	}
	return nil
}

// createBackgroundsTable создает таблицу предысторий
func createBackgroundsTable(db *sql.DB) error {
	query := `
		CREATE TABLE IF NOT EXISTS backgrounds (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			name VARCHAR(255) NOT NULL,
			description TEXT NOT NULL,
			detailed_description TEXT,
			image_url TEXT,
			image_cloudinary_id VARCHAR(255),
			image_cloudinary_url TEXT,
			image_generated BOOLEAN DEFAULT false,
			image_generation_prompt TEXT,
			rarity VARCHAR(50) NOT NULL DEFAULT 'common',
			card_number VARCHAR(50) UNIQUE NOT NULL,
			ability_scores JSONB,
			origin_feat VARCHAR(255),
			skill_proficiencies JSONB,
			tool_proficiency TEXT,
			equipment TEXT,
			type VARCHAR(50),
			author VARCHAR(255) DEFAULT 'Admin',
			source VARCHAR(255),
			tags JSONB,
			is_extended BOOLEAN DEFAULT false,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			deleted_at TIMESTAMP WITH TIME ZONE
		)`
	if _, err := db.Exec(query); err != nil {
		return fmt.Errorf("failed to create backgrounds table: %w", err)
	}
	indexes := []string{
		"CREATE INDEX IF NOT EXISTS idx_backgrounds_card_number ON backgrounds(card_number)",
		"CREATE INDEX IF NOT EXISTS idx_backgrounds_created_at ON backgrounds(created_at DESC)",
		"CREATE INDEX IF NOT EXISTS idx_backgrounds_deleted_at ON backgrounds(deleted_at) WHERE deleted_at IS NOT NULL",
	}
	for _, q := range indexes {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("failed to create index for backgrounds: %w", err)
		}
	}
	trigger := `
		DROP TRIGGER IF EXISTS update_backgrounds_updated_at ON backgrounds;
		CREATE TRIGGER update_backgrounds_updated_at BEFORE UPDATE ON backgrounds
			FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();`
	if _, err := db.Exec(trigger); err != nil {
		return fmt.Errorf("failed to create trigger for backgrounds: %w", err)
	}
	return nil
}

// createImageLibraryTable создает таблицу библиотеки изображений
func createImageLibraryTable(db *sql.DB) error {
	query := `
		CREATE TABLE IF NOT EXISTS image_library (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			cloudinary_id VARCHAR(255) NOT NULL UNIQUE,
			cloudinary_url TEXT NOT NULL,
			original_name VARCHAR(255),
			file_size INTEGER,
			card_name VARCHAR(255),
			card_rarity VARCHAR(50),
			generation_prompt TEXT,
			generation_model VARCHAR(100),
			generation_time_ms INTEGER,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			deleted_at TIMESTAMP WITH TIME ZONE
		)
	`

	if _, err := db.Exec(query); err != nil {
		return fmt.Errorf("failed to create image_library table: %w", err)
	}

	// Создаем индексы
	indexes := []string{
		"CREATE INDEX IF NOT EXISTS idx_image_library_card_name ON image_library USING gin(to_tsvector('russian', card_name))",
		"CREATE INDEX IF NOT EXISTS idx_image_library_card_rarity ON image_library(card_rarity)",
		"CREATE INDEX IF NOT EXISTS idx_image_library_created_at ON image_library(created_at DESC)",
		"CREATE INDEX IF NOT EXISTS idx_image_library_deleted_at ON image_library(deleted_at) WHERE deleted_at IS NOT NULL",
		"CREATE INDEX IF NOT EXISTS idx_image_library_cloudinary_id ON image_library(cloudinary_id)",
	}

	for _, indexQuery := range indexes {
		if _, err := db.Exec(indexQuery); err != nil {
			return fmt.Errorf("failed to create index: %w", err)
		}
	}

	// Создаем триггер для обновления updated_at
	triggerQuery := `
		CREATE OR REPLACE FUNCTION update_updated_at_column()
		RETURNS TRIGGER AS $$
		BEGIN
			NEW.updated_at = CURRENT_TIMESTAMP;
			RETURN NEW;
		END;
		$$ language 'plpgsql';

		DROP TRIGGER IF EXISTS update_image_library_updated_at ON image_library;
		CREATE TRIGGER update_image_library_updated_at 
			BEFORE UPDATE ON image_library 
			FOR EACH ROW 
			EXECUTE FUNCTION update_updated_at_column();
	`

	if _, err := db.Exec(triggerQuery); err != nil {
		return fmt.Errorf("failed to create trigger: %w", err)
	}

	return nil
}

// dropImageLibraryTable удаляет таблицу библиотеки изображений
func dropImageLibraryTable(db *sql.DB) error {
	query := "DROP TABLE IF EXISTS image_library CASCADE"
	_, err := db.Exec(query)
	return err
}

// addExtendedFields добавляет расширенные поля к картам и шаблонам
func addExtendedFields(db *sql.DB) error {
	// Добавляем поля к таблице cards
	cardsQueries := []string{
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS author VARCHAR(255) DEFAULT 'Admin'",
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS source VARCHAR(255)",
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS type VARCHAR(50)",
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS related_cards TEXT",
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS related_actions TEXT",
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS related_effects TEXT",
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS attunement TEXT",
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS tags TEXT",
	}

	for _, query := range cardsQueries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to add field to cards table: %w", err)
		}
	}

	// Добавляем поля к таблице weapon_templates
	weaponQueries := []string{
		"ALTER TABLE weapon_templates ADD COLUMN IF NOT EXISTS author VARCHAR(255) DEFAULT 'Admin'",
		"ALTER TABLE weapon_templates ADD COLUMN IF NOT EXISTS source VARCHAR(255)",
		"ALTER TABLE weapon_templates ADD COLUMN IF NOT EXISTS type VARCHAR(50)",
		"ALTER TABLE weapon_templates ADD COLUMN IF NOT EXISTS related_cards TEXT",
		"ALTER TABLE weapon_templates ADD COLUMN IF NOT EXISTS related_actions TEXT",
		"ALTER TABLE weapon_templates ADD COLUMN IF NOT EXISTS related_effects TEXT",
		"ALTER TABLE weapon_templates ADD COLUMN IF NOT EXISTS attunement TEXT",
		"ALTER TABLE weapon_templates ADD COLUMN IF NOT EXISTS tags TEXT",
	}

	for _, query := range weaponQueries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to add field to weapon_templates table: %w", err)
		}
	}

	// Создаем индексы
	indexQueries := []string{
		"CREATE INDEX IF NOT EXISTS idx_cards_author ON cards(author)",
		"CREATE INDEX IF NOT EXISTS idx_cards_source ON cards(source)",
		"CREATE INDEX IF NOT EXISTS idx_cards_type ON cards(type)",
		"CREATE INDEX IF NOT EXISTS idx_weapon_templates_author ON weapon_templates(author)",
		"CREATE INDEX IF NOT EXISTS idx_weapon_templates_source ON weapon_templates(source)",
		"CREATE INDEX IF NOT EXISTS idx_weapon_templates_type ON weapon_templates(type)",
	}

	for _, query := range indexQueries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to create index: %w", err)
		}
	}

	return nil
}

// removeExtendedFields удаляет расширенные поля
func removeExtendedFields(db *sql.DB) error {
	// Удаляем индексы
	dropIndexQueries := []string{
		"DROP INDEX IF EXISTS idx_cards_author",
		"DROP INDEX IF EXISTS idx_cards_source",
		"DROP INDEX IF EXISTS idx_cards_type",
		"DROP INDEX IF EXISTS idx_weapon_templates_author",
		"DROP INDEX IF EXISTS idx_weapon_templates_source",
		"DROP INDEX IF EXISTS idx_weapon_templates_type",
	}

	for _, query := range dropIndexQueries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to drop index: %w", err)
		}
	}

	// Удаляем поля из таблицы cards
	cardsQueries := []string{
		"ALTER TABLE cards DROP COLUMN IF EXISTS author",
		"ALTER TABLE cards DROP COLUMN IF EXISTS source",
		"ALTER TABLE cards DROP COLUMN IF EXISTS type",
		"ALTER TABLE cards DROP COLUMN IF EXISTS related_cards",
		"ALTER TABLE cards DROP COLUMN IF EXISTS related_actions",
		"ALTER TABLE cards DROP COLUMN IF EXISTS related_effects",
		"ALTER TABLE cards DROP COLUMN IF EXISTS attunement",
		"ALTER TABLE cards DROP COLUMN IF EXISTS tags",
	}

	for _, query := range cardsQueries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to remove field from cards table: %w", err)
		}
	}

	// Удаляем поля из таблицы weapon_templates
	weaponQueries := []string{
		"ALTER TABLE weapon_templates DROP COLUMN IF EXISTS author",
		"ALTER TABLE weapon_templates DROP COLUMN IF EXISTS source",
		"ALTER TABLE weapon_templates DROP COLUMN IF EXISTS type",
		"ALTER TABLE weapon_templates DROP COLUMN IF EXISTS related_cards",
		"ALTER TABLE weapon_templates DROP COLUMN IF EXISTS related_actions",
		"ALTER TABLE weapon_templates DROP COLUMN IF EXISTS related_effects",
		"ALTER TABLE weapon_templates DROP COLUMN IF EXISTS attunement",
		"ALTER TABLE weapon_templates DROP COLUMN IF EXISTS tags",
	}

	for _, query := range weaponQueries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to remove field from weapon_templates table: %w", err)
		}
	}

	return nil
}

// addArmorSupport добавляет поддержку доспехов в weapon_templates
func addArmorSupport(db *sql.DB) error {
	// Обновляем ограничения для категорий, добавляя доспехи
	queries := []string{
		// Удаляем старое ограничение категорий
		"ALTER TABLE weapon_templates DROP CONSTRAINT IF EXISTS weapon_templates_category_check",
		// Добавляем новое ограничение с поддержкой доспехов
		"ALTER TABLE weapon_templates ADD CONSTRAINT weapon_templates_category_check CHECK (category IN ('simple_melee', 'martial_melee', 'simple_ranged', 'martial_ranged', 'light_armor', 'medium_armor', 'heavy_armor', 'shield'))",

		// Удаляем старое ограничение damage_type
		"ALTER TABLE weapon_templates DROP CONSTRAINT IF EXISTS weapon_templates_damage_type_check",
		// Добавляем новое ограничение с поддержкой defense
		"ALTER TABLE weapon_templates ADD CONSTRAINT weapon_templates_damage_type_check CHECK (damage_type IN ('slashing', 'piercing', 'bludgeoning', 'defense'))",

		// Добавляем колонку defense_type для доспехов
		"ALTER TABLE weapon_templates ADD COLUMN IF NOT EXISTS defense_type VARCHAR(20) CHECK (defense_type IN ('cloth', 'light', 'medium', 'heavy') OR defense_type IS NULL)",

		// Добавляем колонку armor_class для класса доспеха
		"ALTER TABLE weapon_templates ADD COLUMN IF NOT EXISTS armor_class VARCHAR(20)",

		// Добавляем колонку strength_requirement для требований к силе
		"ALTER TABLE weapon_templates ADD COLUMN IF NOT EXISTS strength_requirement INTEGER",

		// Добавляем колонку stealth_disadvantage для помехи скрытности
		"ALTER TABLE weapon_templates ADD COLUMN IF NOT EXISTS stealth_disadvantage BOOLEAN DEFAULT FALSE",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute armor support query: %w", err)
		}
	}

	// Создаем индексы для новых полей
	indexQueries := []string{
		"CREATE INDEX IF NOT EXISTS idx_weapon_templates_defense_type ON weapon_templates(defense_type)",
		"CREATE INDEX IF NOT EXISTS idx_weapon_templates_armor_class ON weapon_templates(armor_class)",
		"CREATE INDEX IF NOT EXISTS idx_weapon_templates_strength_requirement ON weapon_templates(strength_requirement)",
		"CREATE INDEX IF NOT EXISTS idx_weapon_templates_stealth_disadvantage ON weapon_templates(stealth_disadvantage)",
	}

	for _, query := range indexQueries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to create armor support index: %w", err)
		}
	}

	return nil
}

// removeArmorSupport удаляет поддержку доспехов из weapon_templates
func removeArmorSupport(db *sql.DB) error {
	// Удаляем индексы
	dropIndexQueries := []string{
		"DROP INDEX IF EXISTS idx_weapon_templates_defense_type",
		"DROP INDEX IF EXISTS idx_weapon_templates_armor_class",
		"DROP INDEX IF EXISTS idx_weapon_templates_strength_requirement",
		"DROP INDEX IF EXISTS idx_weapon_templates_stealth_disadvantage",
	}

	for _, query := range dropIndexQueries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to drop armor support index: %w", err)
		}
	}

	// Удаляем колонки
	queries := []string{
		"ALTER TABLE weapon_templates DROP COLUMN IF EXISTS defense_type",
		"ALTER TABLE weapon_templates DROP COLUMN IF EXISTS armor_class",
		"ALTER TABLE weapon_templates DROP COLUMN IF EXISTS strength_requirement",
		"ALTER TABLE weapon_templates DROP COLUMN IF EXISTS stealth_disadvantage",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to remove armor support column: %w", err)
		}
	}

	// Восстанавливаем старые ограничения
	restoreQueries := []string{
		"ALTER TABLE weapon_templates DROP CONSTRAINT IF EXISTS weapon_templates_category_check",
		"ALTER TABLE weapon_templates ADD CONSTRAINT weapon_templates_category_check CHECK (category IN ('simple_melee', 'martial_melee', 'simple_ranged', 'martial_ranged'))",
		"ALTER TABLE weapon_templates DROP CONSTRAINT IF EXISTS weapon_templates_damage_type_check",
		"ALTER TABLE weapon_templates ADD CONSTRAINT weapon_templates_damage_type_check CHECK (damage_type IN ('slashing', 'piercing', 'bludgeoning'))",
	}

	for _, query := range restoreQueries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to restore original constraints: %w", err)
		}
	}

	return nil
}

// addIsTemplateField добавляет поле is_template в таблицу cards
func addIsTemplateField(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS is_template VARCHAR(20) DEFAULT 'false'",
		"ALTER TABLE cards ADD CONSTRAINT cards_is_template_check CHECK (is_template IN ('false', 'template', 'only_template'))",
		"CREATE INDEX IF NOT EXISTS idx_cards_is_template ON cards(is_template)",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}

	return nil
}

// removeIsTemplateField удаляет поле is_template из таблицы cards
func removeIsTemplateField(db *sql.DB) error {
	queries := []string{
		"DROP INDEX IF EXISTS idx_cards_is_template",
		"ALTER TABLE cards DROP CONSTRAINT IF EXISTS cards_is_template_check",
		"ALTER TABLE cards DROP COLUMN IF EXISTS is_template",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}

	return nil
}

// removeWeaponTemplatesTable удаляет таблицу weapon_templates
func removeWeaponTemplatesTable(db *sql.DB) error {
	queries := []string{
		"DROP TABLE IF EXISTS weapon_templates CASCADE",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}

	return nil
}

// restoreWeaponTemplatesTable восстанавливает таблицу weapon_templates
func restoreWeaponTemplatesTable(db *sql.DB) error {
	queries := []string{
		`CREATE TABLE IF NOT EXISTS weapon_templates (
			id SERIAL PRIMARY KEY,
			name VARCHAR(255) NOT NULL,
			name_en VARCHAR(255) NOT NULL,
			category VARCHAR(50) NOT NULL CHECK (category IN ('simple_melee', 'martial_melee', 'simple_ranged', 'martial_ranged', 'light_armor', 'medium_armor', 'heavy_armor', 'shield')),
			damage_type VARCHAR(20) NOT NULL CHECK (damage_type IN ('slashing', 'piercing', 'bludgeoning', 'defense')),
			damage VARCHAR(20) NOT NULL,
			weight DECIMAL(5,2) NOT NULL,
			price INTEGER NOT NULL,
			properties TEXT[] DEFAULT '{}',
			image_path TEXT,
			image_cloudinary_id VARCHAR(255),
			image_cloudinary_url TEXT,
			image_generated BOOLEAN DEFAULT FALSE,
			author VARCHAR(255) DEFAULT 'Admin',
			source VARCHAR(255),
			type VARCHAR(50),
			related_cards TEXT[] DEFAULT '{}',
			related_actions TEXT[] DEFAULT '{}',
			related_effects TEXT[] DEFAULT '{}',
			attunement TEXT,
			tags TEXT[] DEFAULT '{}',
			defense_type VARCHAR(20),
			armor_class VARCHAR(20),
			strength_requirement INTEGER,
			stealth_disadvantage BOOLEAN DEFAULT FALSE,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
		)`,
		"CREATE INDEX IF NOT EXISTS idx_weapon_templates_category ON weapon_templates(category)",
		"CREATE INDEX IF NOT EXISTS idx_weapon_templates_damage_type ON weapon_templates(damage_type)",
		"CREATE INDEX IF NOT EXISTS idx_weapon_templates_defense_type ON weapon_templates(defense_type)",
		"CREATE INDEX IF NOT EXISTS idx_weapon_templates_armor_class ON weapon_templates(armor_class)",
		"CREATE INDEX IF NOT EXISTS idx_weapon_templates_strength_requirement ON weapon_templates(strength_requirement)",
		"CREATE INDEX IF NOT EXISTS idx_weapon_templates_stealth_disadvantage ON weapon_templates(stealth_disadvantage)",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}

	return nil
}

// addDetailedDescriptionField добавляет поле detailed_description в таблицу cards
func addDetailedDescriptionField(db *sql.DB) error {
	query := `ALTER TABLE cards ADD COLUMN detailed_description TEXT`
	_, err := db.Exec(query)
	if err != nil {
		return fmt.Errorf("failed to add detailed_description column: %w", err)
	}
	return nil
}

// removeDetailedDescriptionField удаляет поле detailed_description из таблицы cards
func removeDetailedDescriptionField(db *sql.DB) error {
	query := `ALTER TABLE cards DROP COLUMN IF EXISTS detailed_description`
	_, err := db.Exec(query)
	if err != nil {
		return fmt.Errorf("failed to remove detailed_description column: %w", err)
	}
	return nil
}

// addSlotField добавляет поле slot в таблицу cards
func addSlotField(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS slot VARCHAR(20)",
		"ALTER TABLE cards ADD CONSTRAINT cards_slot_check CHECK (slot IN ('head', 'body', 'arms', 'feet', 'cloak', 'one_hand', 'versatile', 'two_hands', 'necklace', 'ring') OR slot IS NULL)",
		"CREATE INDEX IF NOT EXISTS idx_cards_slot ON cards(slot)",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}

	return nil
}

// removeSlotField удаляет поле slot из таблицы cards
func removeSlotField(db *sql.DB) error {
	queries := []string{
		"DROP INDEX IF EXISTS idx_cards_slot",
		"ALTER TABLE cards DROP CONSTRAINT IF EXISTS cards_slot_check",
		"ALTER TABLE cards DROP COLUMN IF EXISTS slot",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}

	return nil
}

// addIsEquippedField добавляет поле is_equipped в таблицу inventory_items
func addIsEquippedField(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS is_equipped BOOLEAN NOT NULL DEFAULT false",
		"CREATE INDEX IF NOT EXISTS idx_inventory_items_is_equipped ON inventory_items(is_equipped)",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}

	return nil
}

// removeIsEquippedField удаляет поле is_equipped из таблицы inventory_items
func removeIsEquippedField(db *sql.DB) error {
	queries := []string{
		"DROP INDEX IF EXISTS idx_inventory_items_is_equipped",
		"ALTER TABLE inventory_items DROP COLUMN IF EXISTS is_equipped",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}

	return nil
}

// createCharactersV2Table создает таблицу персонажей V2
func createCharactersV2Table(db *sql.DB) error {
	query := `
		CREATE TABLE IF NOT EXISTS characters_v2 (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			user_id UUID NOT NULL,
			group_id UUID,
			name VARCHAR(255) NOT NULL,
			race VARCHAR(100) NOT NULL,
			class VARCHAR(100) NOT NULL,
			level INTEGER NOT NULL DEFAULT 1,
			speed INTEGER NOT NULL DEFAULT 30,
			strength INTEGER NOT NULL DEFAULT 10,
			dexterity INTEGER NOT NULL DEFAULT 10,
			constitution INTEGER NOT NULL DEFAULT 10,
			intelligence INTEGER NOT NULL DEFAULT 10,
			wisdom INTEGER NOT NULL DEFAULT 10,
			charisma INTEGER NOT NULL DEFAULT 10,
			max_hp INTEGER NOT NULL DEFAULT 1,
			current_hp INTEGER NOT NULL DEFAULT 1,
			saving_throw_proficiencies TEXT,
			skill_proficiencies TEXT,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
			FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE SET NULL,
			CHECK (level >= 1 AND level <= 20),
			CHECK (speed >= 1),
			CHECK (strength >= 1 AND strength <= 30),
			CHECK (dexterity >= 1 AND dexterity <= 30),
			CHECK (constitution >= 1 AND constitution <= 30),
			CHECK (intelligence >= 1 AND intelligence <= 30),
			CHECK (wisdom >= 1 AND wisdom <= 30),
			CHECK (charisma >= 1 AND charisma <= 30),
			CHECK (max_hp >= 1),
			CHECK (current_hp >= 0)
		)
	`

	if _, err := db.Exec(query); err != nil {
		return fmt.Errorf("failed to create characters_v2 table: %w", err)
	}

	// Создаем индексы
	indexes := []string{
		"CREATE INDEX IF NOT EXISTS idx_characters_v2_user_id ON characters_v2(user_id)",
		"CREATE INDEX IF NOT EXISTS idx_characters_v2_group_id ON characters_v2(group_id)",
		"CREATE INDEX IF NOT EXISTS idx_characters_v2_name ON characters_v2(name)",
	}

	for _, indexQuery := range indexes {
		if _, err := db.Exec(indexQuery); err != nil {
			return fmt.Errorf("failed to create index: %w", err)
		}
	}

	return nil
}

// dropCharactersV2Table удаляет таблицу персонажей V2
func dropCharactersV2Table(db *sql.DB) error {
	query := "DROP TABLE IF EXISTS characters_v2"
	if _, err := db.Exec(query); err != nil {
		return fmt.Errorf("failed to drop characters_v2 table: %w", err)
	}
	return nil
}

// addTextFormattingFields добавляет поля text_alignment и text_font_size в таблицу cards
func addTextFormattingFields(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS text_alignment VARCHAR(20) CHECK (text_alignment IN ('left', 'center', 'right'))",
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS text_font_size INTEGER CHECK (text_font_size >= 8 AND text_font_size <= 24)",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}

	return nil
}

// removeTextFormattingFields удаляет поля text_alignment и text_font_size из таблицы cards
func removeTextFormattingFields(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards DROP COLUMN IF EXISTS text_alignment",
		"ALTER TABLE cards DROP COLUMN IF EXISTS text_font_size",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}

	return nil
}

// addDetailedDescriptionToggleFields добавляет поля show_detailed_description, detailed_description_alignment и detailed_description_font_size в таблицу cards
func addDetailedDescriptionToggleFields(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS show_detailed_description BOOLEAN DEFAULT FALSE",
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS detailed_description_alignment VARCHAR(20) CHECK (detailed_description_alignment IN ('left', 'center', 'right'))",
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS detailed_description_font_size INTEGER CHECK (detailed_description_font_size >= 8 AND detailed_description_font_size <= 24)",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}

	return nil
}

// removeDetailedDescriptionToggleFields удаляет поля show_detailed_description, detailed_description_alignment и detailed_description_font_size из таблицы cards
func removeDetailedDescriptionToggleFields(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards DROP COLUMN IF EXISTS show_detailed_description",
		"ALTER TABLE cards DROP COLUMN IF EXISTS detailed_description_alignment",
		"ALTER TABLE cards DROP COLUMN IF EXISTS detailed_description_font_size",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}

	return nil
}

// fixCharacterV2ForeignKey временно удаляет ограничение внешнего ключа для character_id в inventories
func fixCharacterV2ForeignKey(db *sql.DB) error {
	// Удаляем все внешние ключи для character_id в таблице inventories
	// Это позволит системе работать без ограничений, пока мы не определимся с системой персонажей
	dropQueries := []string{
		"ALTER TABLE inventories DROP CONSTRAINT IF EXISTS fk_inventories_character_id",
		"ALTER TABLE inventories DROP CONSTRAINT IF EXISTS fk_inventories_character_v2_id",
		"ALTER TABLE inventories DROP CONSTRAINT IF EXISTS inventories_character_id_fkey",
	}

	for _, query := range dropQueries {
		if _, err := db.Exec(query); err != nil {
			// Игнорируем ошибки, если ограничение не существует
			// Это нормально, так как мы используем IF EXISTS
		}
	}

	return nil
}

// restoreCharacterForeignKey восстанавливает внешний ключ для characters (для отката)
func restoreCharacterForeignKey(db *sql.DB) error {
	// Восстанавливаем внешний ключ для characters
	createQuery := `
		ALTER TABLE inventories ADD CONSTRAINT fk_inventories_character_id 
		FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
	`
	if _, err := db.Exec(createQuery); err != nil {
		return fmt.Errorf("failed to restore characters foreign key: %w", err)
	}

	return nil
}

// addPerformanceIndexes добавляет индексы для ускорения операций с инвентарем
func addPerformanceIndexes(db *sql.DB) error {
	indexes := []string{
		// Индексы для таблицы inventories
		"CREATE INDEX IF NOT EXISTS idx_inventories_character_id ON inventories(character_id)",
		"CREATE INDEX IF NOT EXISTS idx_inventories_type ON inventories(type)",
		"CREATE INDEX IF NOT EXISTS idx_inventories_character_type ON inventories(character_id, type)",

		// Индексы для таблицы inventory_items
		"CREATE INDEX IF NOT EXISTS idx_inventory_items_inventory_id ON inventory_items(inventory_id)",
		"CREATE INDEX IF NOT EXISTS idx_inventory_items_card_id ON inventory_items(card_id)",
		"CREATE INDEX IF NOT EXISTS idx_inventory_items_inventory_card ON inventory_items(inventory_id, card_id)",

		// Индексы для таблицы cards
		"CREATE INDEX IF NOT EXISTS idx_cards_id_deleted ON cards(id) WHERE deleted_at IS NULL",
		"CREATE INDEX IF NOT EXISTS idx_cards_template_deleted ON cards(is_template, deleted_at)",

		// Индексы для таблицы characters_v2
		"CREATE INDEX IF NOT EXISTS idx_characters_v2_user_id ON characters_v2(user_id)",
		"CREATE INDEX IF NOT EXISTS idx_characters_v2_id_user ON characters_v2(id, user_id)",
	}

	for _, indexQuery := range indexes {
		if _, err := db.Exec(indexQuery); err != nil {
			return fmt.Errorf("failed to create index '%s': %w", indexQuery, err)
		}
	}

	return nil
}

// removePerformanceIndexes удаляет индексы производительности
func removePerformanceIndexes(db *sql.DB) error {
	indexes := []string{
		"DROP INDEX IF EXISTS idx_inventories_character_id",
		"DROP INDEX IF EXISTS idx_inventories_type",
		"DROP INDEX IF EXISTS idx_inventories_character_type",
		"DROP INDEX IF EXISTS idx_inventory_items_inventory_id",
		"DROP INDEX IF EXISTS idx_inventory_items_card_id",
		"DROP INDEX IF EXISTS idx_inventory_items_inventory_card",
		"DROP INDEX IF EXISTS idx_cards_id_deleted",
		"DROP INDEX IF EXISTS idx_cards_template_deleted",
		"DROP INDEX IF EXISTS idx_characters_v2_user_id",
		"DROP INDEX IF EXISTS idx_characters_v2_id_user",
	}

	for _, indexQuery := range indexes {
		if _, err := db.Exec(indexQuery); err != nil {
			return fmt.Errorf("failed to drop index '%s': %w", indexQuery, err)
		}
	}

	return nil
}

// addEquippedSlotField добавляет поле equipped_slot в таблицу inventory_items
func addEquippedSlotField(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS equipped_slot VARCHAR(50)",
		"CREATE INDEX IF NOT EXISTS idx_inventory_items_equipped_slot ON inventory_items(equipped_slot)",
		"COMMENT ON COLUMN inventory_items.equipped_slot IS 'Слот экипировки предмета (head, body, arms, feet, ring, necklace, cloak, one_hand, versatile)'",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}

	return nil
}

// removeEquippedSlotField удаляет поле equipped_slot из таблицы inventory_items
func removeEquippedSlotField(db *sql.DB) error {
	queries := []string{
		"DROP INDEX IF EXISTS idx_inventory_items_equipped_slot",
		"ALTER TABLE inventory_items DROP COLUMN IF EXISTS equipped_slot",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}

	return nil
}

// addEffectsField добавляет поле effects в таблицу cards
func addEffectsField(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS effects JSONB",
		"COMMENT ON COLUMN cards.effects IS 'Эффекты предмета в формате JSON: массив объектов с полями target_type, target_specific, modifier, value'",
		"CREATE INDEX IF NOT EXISTS idx_cards_effects ON cards USING GIN (effects)",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// removeEffectsField удаляет поле effects из таблицы cards
func removeEffectsField(db *sql.DB) error {
	queries := []string{
		"DROP INDEX IF EXISTS idx_cards_effects",
		"ALTER TABLE cards DROP COLUMN IF EXISTS effects",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// createShopsTable создает таблицу магазинов для хранения ассортиментов
func createShopsTable(db *sql.DB) error {
	query := `
        CREATE TABLE IF NOT EXISTS shops (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            slug VARCHAR(64) UNIQUE NOT NULL,
            data JSONB NOT NULL,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        )
    `
	if _, err := db.Exec(query); err != nil {
		return fmt.Errorf("failed to create shops table: %w", err)
	}

	// Индексы
	indexes := []string{
		"CREATE INDEX IF NOT EXISTS idx_shops_created_at ON shops(created_at DESC)",
	}
	for _, q := range indexes {
		if _, err := db.Exec(q); err != nil {
			return fmt.Errorf("failed to create index for shops: %w", err)
		}
	}
	return nil
}

// dropShopsTable удаляет таблицу магазинов
func dropShopsTable(db *sql.DB) error {
	_, err := db.Exec("DROP TABLE IF EXISTS shops CASCADE")
	return err
}

// createActionsTable создает таблицу действий
func createActionsTable(db *sql.DB) error {
	query := `
		CREATE TABLE IF NOT EXISTS actions (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			name VARCHAR(255) NOT NULL,
			description TEXT NOT NULL,
			detailed_description TEXT,
			image_url TEXT,
			image_cloudinary_id VARCHAR(255),
			image_cloudinary_url TEXT,
			image_generated BOOLEAN DEFAULT false,
			image_generation_prompt TEXT,
			rarity VARCHAR(50) NOT NULL DEFAULT 'common',
			card_number VARCHAR(50) UNIQUE NOT NULL,
			resource TEXT,
			recharge VARCHAR(50) CHECK (recharge IN ('custom', 'per_turn', 'per_battle', 'short_rest', 'long_rest')),
			recharge_custom TEXT,
			script JSONB,
			action_type VARCHAR(50) NOT NULL CHECK (action_type IN ('base_action', 'class_feature', 'item_property')),
			type VARCHAR(50),
			author VARCHAR(255) DEFAULT 'Admin',
			source VARCHAR(255),
			tags TEXT[],
			price INTEGER,
			weight DECIMAL(5,2),
			properties TEXT[],
			related_cards TEXT[],
			related_actions TEXT[],
			is_extended BOOLEAN DEFAULT false,
			description_font_size INTEGER,
			text_alignment VARCHAR(20),
			text_font_size INTEGER,
			show_detailed_description BOOLEAN DEFAULT false,
			detailed_description_alignment VARCHAR(20),
			detailed_description_font_size INTEGER,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			deleted_at TIMESTAMP WITH TIME ZONE
		)
	`

	if _, err := db.Exec(query); err != nil {
		return fmt.Errorf("failed to create actions table: %w", err)
	}

	// Создаем индексы
	indexes := []string{
		"CREATE INDEX IF NOT EXISTS idx_actions_rarity ON actions(rarity)",
		"CREATE INDEX IF NOT EXISTS idx_actions_name ON actions USING gin(to_tsvector('russian', name))",
		"CREATE INDEX IF NOT EXISTS idx_actions_resource ON actions(resource)",
		"CREATE INDEX IF NOT EXISTS idx_actions_action_type ON actions(action_type)",
		"CREATE INDEX IF NOT EXISTS idx_actions_card_number ON actions(card_number)",
		"CREATE INDEX IF NOT EXISTS idx_actions_created_at ON actions(created_at DESC)",
		"CREATE INDEX IF NOT EXISTS idx_actions_deleted_at ON actions(deleted_at) WHERE deleted_at IS NOT NULL",
	}

	for _, indexQuery := range indexes {
		if _, err := db.Exec(indexQuery); err != nil {
			return fmt.Errorf("failed to create index for actions: %w", err)
		}
	}

	// Создаем триггер для автоматического обновления updated_at
	triggerQuery := `
		DROP TRIGGER IF EXISTS update_actions_updated_at ON actions;
		CREATE TRIGGER update_actions_updated_at 
			BEFORE UPDATE ON actions 
			FOR EACH ROW 
			EXECUTE FUNCTION update_updated_at_column();
	`

	if _, err := db.Exec(triggerQuery); err != nil {
		return fmt.Errorf("failed to create trigger for actions: %w", err)
	}

	return nil
}

// dropActionsTable удаляет таблицу действий
func dropActionsTable(db *sql.DB) error {
	_, err := db.Exec("DROP TABLE IF EXISTS actions CASCADE")
	return err
}

// createEffectsTable создает таблицу пассивных эффектов
func createEffectsTable(db *sql.DB) error {
	query := `
		CREATE TABLE IF NOT EXISTS effects (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			name VARCHAR(255) NOT NULL,
			description TEXT NOT NULL,
			detailed_description TEXT,
			image_url TEXT,
			image_cloudinary_id VARCHAR(255),
			image_cloudinary_url TEXT,
			image_generated BOOLEAN DEFAULT false,
			image_generation_prompt TEXT,
			rarity VARCHAR(50) NOT NULL DEFAULT 'common',
			card_number VARCHAR(50) UNIQUE NOT NULL,
			effect_type VARCHAR(50) NOT NULL CHECK (effect_type IN ('passive', 'conditional', 'triggered', 'species_ability', 'class_ability', 'feat_ability', 'item_effect', 'spell_effect', 'negative_effect', 'positive_effect')),
			condition_description TEXT,
			script JSONB,
			type VARCHAR(50),
			author VARCHAR(255) DEFAULT 'Admin',
			source VARCHAR(255),
			tags TEXT[],
			price INTEGER,
			weight DECIMAL(5,2),
			properties TEXT[],
			related_cards TEXT[],
			related_actions TEXT[],
			related_effects TEXT[],
			is_extended BOOLEAN DEFAULT false,
			description_font_size INTEGER,
			text_alignment VARCHAR(20),
			text_font_size INTEGER,
			show_detailed_description BOOLEAN DEFAULT false,
			detailed_description_alignment VARCHAR(20),
			detailed_description_font_size INTEGER,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			deleted_at TIMESTAMP WITH TIME ZONE
		)
	`

	if _, err := db.Exec(query); err != nil {
		return fmt.Errorf("failed to create effects table: %w", err)
	}

	// Создаем индексы
	indexes := []string{
		"CREATE INDEX IF NOT EXISTS idx_effects_rarity ON effects(rarity)",
		"CREATE INDEX IF NOT EXISTS idx_effects_name ON effects USING gin(to_tsvector('russian', name))",
		"CREATE INDEX IF NOT EXISTS idx_effects_effect_type ON effects(effect_type)",
		"CREATE INDEX IF NOT EXISTS idx_effects_card_number ON effects(card_number)",
		"CREATE INDEX IF NOT EXISTS idx_effects_created_at ON effects(created_at DESC)",
		"CREATE INDEX IF NOT EXISTS idx_effects_deleted_at ON effects(deleted_at) WHERE deleted_at IS NOT NULL",
	}

	for _, indexQuery := range indexes {
		if _, err := db.Exec(indexQuery); err != nil {
			return fmt.Errorf("failed to create index for effects: %w", err)
		}
	}

	// Создаем триггер для автоматического обновления updated_at
	triggerQuery := `
		DROP TRIGGER IF EXISTS update_effects_updated_at ON effects;
		CREATE TRIGGER update_effects_updated_at 
			BEFORE UPDATE ON effects 
			FOR EACH ROW 
			EXECUTE FUNCTION update_updated_at_column();
	`

	if _, err := db.Exec(triggerQuery); err != nil {
		return fmt.Errorf("failed to create trigger for effects: %w", err)
	}

	return nil
}

// dropEffectsTable удаляет таблицу пассивных эффектов
func dropEffectsTable(db *sql.DB) error {
	_, err := db.Exec("DROP TABLE IF EXISTS effects CASCADE")
	return err
}

// addWeaponTypeField добавляет поле weapon_type в таблицу cards
func addWeaponTypeField(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS weapon_type VARCHAR(50)",
		"CREATE INDEX IF NOT EXISTS idx_cards_weapon_type ON cards(weapon_type)",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// removeWeaponTypeField удаляет поле weapon_type из таблицы cards
func removeWeaponTypeField(db *sql.DB) error {
	queries := []string{
		"DROP INDEX IF EXISTS idx_cards_weapon_type",
		"ALTER TABLE cards DROP COLUMN IF EXISTS weapon_type",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// addCharacterV3ProficienciesFields добавляет поля для владений персонажа V3 в таблицу characters
func addCharacterV3ProficienciesFields(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE characters ADD COLUMN IF NOT EXISTS weapon_proficiencies JSONB",
		"ALTER TABLE characters ADD COLUMN IF NOT EXISTS damage_resistances JSONB",
		"ALTER TABLE characters ADD COLUMN IF NOT EXISTS language_proficiencies JSONB",
		"ALTER TABLE characters ADD COLUMN IF NOT EXISTS armor_proficiencies JSONB",
		"CREATE INDEX IF NOT EXISTS idx_characters_weapon_proficiencies ON characters USING GIN (weapon_proficiencies)",
		"CREATE INDEX IF NOT EXISTS idx_characters_damage_resistances ON characters USING GIN (damage_resistances)",
		"CREATE INDEX IF NOT EXISTS idx_characters_language_proficiencies ON characters USING GIN (language_proficiencies)",
		"CREATE INDEX IF NOT EXISTS idx_characters_armor_proficiencies ON characters USING GIN (armor_proficiencies)",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// removeCharacterV3ProficienciesFields удаляет поля владений персонажа V3 из таблицы characters
func removeCharacterV3ProficienciesFields(db *sql.DB) error {
	queries := []string{
		"DROP INDEX IF EXISTS idx_characters_armor_proficiencies",
		"DROP INDEX IF EXISTS idx_characters_language_proficiencies",
		"DROP INDEX IF EXISTS idx_characters_damage_resistances",
		"DROP INDEX IF EXISTS idx_characters_weapon_proficiencies",
		"ALTER TABLE characters DROP COLUMN IF EXISTS armor_proficiencies",
		"ALTER TABLE characters DROP COLUMN IF EXISTS language_proficiencies",
		"ALTER TABLE characters DROP COLUMN IF EXISTS damage_resistances",
		"ALTER TABLE characters DROP COLUMN IF EXISTS weapon_proficiencies",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// addImageLibraryItemFields добавляет поля item_type, weapon_type, armor_type, slot в таблицу image_library
func addImageLibraryItemFields(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE image_library ADD COLUMN IF NOT EXISTS item_type VARCHAR(50)",
		"ALTER TABLE image_library ADD COLUMN IF NOT EXISTS weapon_type VARCHAR(50)",
		"ALTER TABLE image_library ADD COLUMN IF NOT EXISTS armor_type VARCHAR(50)",
		"ALTER TABLE image_library ADD COLUMN IF NOT EXISTS slot VARCHAR(20)",
		"CREATE INDEX IF NOT EXISTS idx_image_library_item_type ON image_library(item_type)",
		"CREATE INDEX IF NOT EXISTS idx_image_library_weapon_type ON image_library(weapon_type)",
		"CREATE INDEX IF NOT EXISTS idx_image_library_armor_type ON image_library(armor_type)",
		"CREATE INDEX IF NOT EXISTS idx_image_library_slot ON image_library(slot)",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// removeImageLibraryItemFields удаляет поля item_type, weapon_type, armor_type, slot из таблицы image_library
func removeImageLibraryItemFields(db *sql.DB) error {
	queries := []string{
		"DROP INDEX IF EXISTS idx_image_library_slot",
		"DROP INDEX IF EXISTS idx_image_library_armor_type",
		"DROP INDEX IF EXISTS idx_image_library_weapon_type",
		"DROP INDEX IF EXISTS idx_image_library_item_type",
		"ALTER TABLE image_library DROP COLUMN IF EXISTS slot",
		"ALTER TABLE image_library DROP COLUMN IF EXISTS armor_type",
		"ALTER TABLE image_library DROP COLUMN IF EXISTS weapon_type",
		"ALTER TABLE image_library DROP COLUMN IF EXISTS item_type",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// removeActionsResourceCheck удаляет CHECK constraint из колонки resource в таблице actions
func removeActionsResourceCheck(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE actions DROP CONSTRAINT IF EXISTS actions_resource_check",
		"ALTER TABLE actions ALTER COLUMN resource TYPE TEXT",
		"ALTER TABLE actions ALTER COLUMN resource DROP NOT NULL",
		"COMMENT ON COLUMN actions.resource IS 'Ресурсы действия через запятую (action, bonus_action, reaction, free_action)'",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// restoreActionsResourceCheck восстанавливает CHECK constraint для колонки resource в таблице actions
func restoreActionsResourceCheck(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE actions ALTER COLUMN resource TYPE VARCHAR(50)",
		"ALTER TABLE actions ALTER COLUMN resource SET NOT NULL",
		"ALTER TABLE actions ADD CONSTRAINT actions_resource_check CHECK (resource IN ('action', 'bonus_action', 'reaction', 'free_action'))",
		"COMMENT ON COLUMN actions.resource IS 'Ресурс действия (action, bonus_action, reaction, free_action)'",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// addActionDistanceField добавляет поле distance в таблицу actions
func addActionDistanceField(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE actions ADD COLUMN IF NOT EXISTS distance VARCHAR(100)",
		"COMMENT ON COLUMN actions.distance IS 'Дальность действия (например, \"5 футов\", \"30 футов\", \"На себя\")'",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// removeActionDistanceField удаляет поле distance из таблицы actions
func removeActionDistanceField(db *sql.DB) error {
	query := "ALTER TABLE actions DROP COLUMN IF EXISTS distance"
	if _, err := db.Exec(query); err != nil {
		return fmt.Errorf("failed to execute query '%s': %w", query, err)
	}
	return nil
}

// addEffectsResourcesToCharactersV2 добавляет поля для эффектов и ресурсов в characters_v2
func addEffectsResourcesToCharactersV2(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE characters_v2 ADD COLUMN IF NOT EXISTS active_effects JSONB DEFAULT '[]'::jsonb",
		"ALTER TABLE characters_v2 ADD COLUMN IF NOT EXISTS resources JSONB DEFAULT '{}'::jsonb",
		"ALTER TABLE characters_v2 ADD COLUMN IF NOT EXISTS max_resources JSONB DEFAULT '{}'::jsonb",
		"COMMENT ON COLUMN characters_v2.active_effects IS 'Массив активных эффектов с метаданными (duration, script и т.д.)'",
		"COMMENT ON COLUMN characters_v2.resources IS 'Текущие значения ресурсов (заряды ярости, ячейки заклинаний и т.д.)'",
		"COMMENT ON COLUMN characters_v2.max_resources IS 'Максимальные значения ресурсов для восстановления'",
		"CREATE INDEX IF NOT EXISTS idx_characters_v2_active_effects ON characters_v2 USING GIN (active_effects)",
		"CREATE INDEX IF NOT EXISTS idx_characters_v2_resources ON characters_v2 USING GIN (resources)",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// removeEffectsResourcesFromCharactersV2 удаляет поля эффектов и ресурсов из characters_v2
func removeEffectsResourcesFromCharactersV2(db *sql.DB) error {
	queries := []string{
		"DROP INDEX IF EXISTS idx_characters_v2_resources",
		"DROP INDEX IF EXISTS idx_characters_v2_active_effects",
		"ALTER TABLE characters_v2 DROP COLUMN IF EXISTS max_resources",
		"ALTER TABLE characters_v2 DROP COLUMN IF EXISTS resources",
		"ALTER TABLE characters_v2 DROP COLUMN IF EXISTS active_effects",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// addAttunementRangeFields добавляет поля requires_attunement и range в таблицу cards
func addAttunementRangeFields(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS requires_attunement BOOLEAN DEFAULT FALSE",
		`ALTER TABLE cards ADD COLUMN IF NOT EXISTS "range" VARCHAR(50)`,
		"COMMENT ON COLUMN cards.requires_attunement IS 'Требуется ли настройка на предмет'",
		`COMMENT ON COLUMN cards."range" IS 'Дальность предмета (например, "30/120")'`,
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// removeAttunementRangeFields удаляет поля requires_attunement и range из таблицы cards
func removeAttunementRangeFields(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards DROP COLUMN IF EXISTS requires_attunement",
		`ALTER TABLE cards DROP COLUMN IF EXISTS "range"`,
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// updateRageAction обновляет действие Ярость с скриптом и ресурсами
func updateRageAction(db *sql.DB) error {
	// Обновляем ресурсы действия
	updateResourceQuery := "UPDATE actions SET resource = 'bonus_action,rage_charge' WHERE card_number = 'action_barbarian_rage_2'"
	if _, err := db.Exec(updateResourceQuery); err != nil {
		return fmt.Errorf("failed to update action resources: %w", err)
	}

	// Обновляем скрипт действия (используем правильное экранирование для PostgreSQL)
	scriptJSON := `{"resource_cost":["bonus_action","rage_charge"],"duration":"10 rounds","effects":[{"name":"rage_damage_modifier","type":"attack_modifier","attack_range":"melee","attack_type":"weapon","modifies":"damage_roll","modifier_type":"add","modifier":"+2","conditions":{"attack_attribute":"strength"}},{"type":"resistance","resistances":[{"damage_type":"bludgeoning","resistance_type":"resistance"},{"damage_type":"piercing","resistance_type":"resistance"},{"damage_type":"slashing","resistance_type":"resistance"}]},{"type":"ability_check_modifier","ability_checks":["athletics"],"modifier":"advantage"},{"type":"saving_throw_modifier","saving_throws":["strength"],"modifier":"advantage"},{"type":"spell_restriction","restriction":"cannot_cast_or_concentrate"}],"end_action":{"name":"Выйти из Ярости","resource_cost":["bonus_action"],"ends_effect":true}}`

	updateScriptQuery := fmt.Sprintf("UPDATE actions SET script = '%s'::jsonb WHERE card_number = 'action_barbarian_rage_2'", scriptJSON)
	if _, err := db.Exec(updateScriptQuery); err != nil {
		return fmt.Errorf("failed to update action script: %w", err)
	}

	return nil
}

// rollbackRageAction откатывает изменения действия Ярость
func rollbackRageAction(db *sql.DB) error {
	// Очищаем скрипт и ресурсы (можно оставить пустыми или вернуть к предыдущему состоянию)
	queries := []string{
		"UPDATE actions SET script = NULL WHERE card_number = 'action_barbarian_rage_2'",
		"UPDATE actions SET resource = '' WHERE card_number = 'action_barbarian_rage_2'",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// addElementalDamageFields добавляет поля стихийного урона в таблицу cards
func addElementalDamageFields(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS elemental_damage_value VARCHAR(20)",
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS elemental_damage_type VARCHAR(20)",
		"COMMENT ON COLUMN cards.elemental_damage_value IS 'Дополнительный стихийный урон (например, 1d4)'",
		"COMMENT ON COLUMN cards.elemental_damage_type IS 'Тип стихийного урона (fire, cold, acid, poison, necrotic, lightning, psychic, radiant, thunder, force)'",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// removeElementalDamageFields удаляет поля стихийного урона из таблицы cards
func removeElementalDamageFields(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards DROP COLUMN IF EXISTS elemental_damage_value",
		"ALTER TABLE cards DROP COLUMN IF EXISTS elemental_damage_type",
	}

	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// addBattleProfileField добавляет поле battle_profile в таблицу cards
func addBattleProfileField(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS battle_profile JSONB",
		"COMMENT ON COLUMN cards.battle_profile IS 'Боевой профиль предмета для сервиса battle'",
		"CREATE INDEX IF NOT EXISTS idx_cards_battle_profile ON cards USING GIN (battle_profile)",
	}
	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// removeBattleProfileField удаляет поле battle_profile из таблицы cards
func removeBattleProfileField(db *sql.DB) error {
	queries := []string{
		"DROP INDEX IF EXISTS idx_cards_battle_profile",
		"ALTER TABLE cards DROP COLUMN IF EXISTS battle_profile",
	}
	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// addCustomRarityColorField добавляет поле custom_rarity_color в таблицу cards
func addCustomRarityColorField(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS custom_rarity_color VARCHAR(7)",
		"COMMENT ON COLUMN cards.custom_rarity_color IS 'HEX-цвет (#RRGGBB) для редкости custom'",
	}
	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// removeCustomRarityColorField удаляет поле custom_rarity_color из таблицы cards
func removeCustomRarityColorField(db *sql.DB) error {
	if _, err := db.Exec("ALTER TABLE cards DROP COLUMN IF EXISTS custom_rarity_color"); err != nil {
		return fmt.Errorf("failed to drop custom_rarity_color: %w", err)
	}
	return nil
}

// createSpellsTable создает таблицу заклинаний
func createSpellsTable(db *sql.DB) error {
	query := `
		CREATE TABLE IF NOT EXISTS spells (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			name VARCHAR(255) NOT NULL,
			description TEXT NOT NULL,
			detailed_description TEXT,
			image_url TEXT,
			image_cloudinary_id VARCHAR(255),
			image_cloudinary_url TEXT,
			image_generated BOOLEAN DEFAULT false,
			image_generation_prompt TEXT,
			rarity VARCHAR(50) NOT NULL DEFAULT 'common',
			card_number VARCHAR(50) UNIQUE NOT NULL,
			level INTEGER NOT NULL DEFAULT 0,
			school VARCHAR(100),
			casting_time TEXT,
			range TEXT,
			component_verbal BOOLEAN DEFAULT false,
			component_somatic BOOLEAN DEFAULT false,
			component_material BOOLEAN DEFAULT false,
			material_text TEXT,
			duration TEXT,
			classes JSONB,
			subclasses JSONB,
			attack_roll BOOLEAN DEFAULT false,
			saving_throw BOOLEAN DEFAULT false,
			concentration BOOLEAN DEFAULT false,
			ritual BOOLEAN DEFAULT false,
			save_types JSONB,
			damage JSONB,
			area TEXT,
			is_healing BOOLEAN DEFAULT false,
			heal_dice VARCHAR(50),
			save_outcome TEXT,
			upcast_description TEXT,
			type VARCHAR(50),
			author VARCHAR(255) DEFAULT 'Admin',
			source VARCHAR(255),
			tags TEXT[],
			is_extended BOOLEAN DEFAULT false,
			created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
			deleted_at TIMESTAMP WITH TIME ZONE
		)
	`

	if _, err := db.Exec(query); err != nil {
		return fmt.Errorf("failed to create spells table: %w", err)
	}

	indexes := []string{
		"CREATE INDEX IF NOT EXISTS idx_spells_rarity ON spells(rarity)",
		"CREATE INDEX IF NOT EXISTS idx_spells_name ON spells USING gin(to_tsvector('russian', name))",
		"CREATE INDEX IF NOT EXISTS idx_spells_level ON spells(level)",
		"CREATE INDEX IF NOT EXISTS idx_spells_school ON spells(school)",
		"CREATE INDEX IF NOT EXISTS idx_spells_card_number ON spells(card_number)",
		"CREATE INDEX IF NOT EXISTS idx_spells_created_at ON spells(created_at DESC)",
		"CREATE INDEX IF NOT EXISTS idx_spells_deleted_at ON spells(deleted_at) WHERE deleted_at IS NOT NULL",
	}

	for _, indexQuery := range indexes {
		if _, err := db.Exec(indexQuery); err != nil {
			return fmt.Errorf("failed to create index for spells: %w", err)
		}
	}

	triggerQuery := `
		DROP TRIGGER IF EXISTS update_spells_updated_at ON spells;
		CREATE TRIGGER update_spells_updated_at
			BEFORE UPDATE ON spells
			FOR EACH ROW
			EXECUTE FUNCTION update_updated_at_column();
	`

	if _, err := db.Exec(triggerQuery); err != nil {
		return fmt.Errorf("failed to create trigger for spells: %w", err)
	}

	return nil
}

// dropSpellsTable удаляет таблицу заклинаний
func dropSpellsTable(db *sql.DB) error {
	_, err := db.Exec("DROP TABLE IF EXISTS spells CASCADE")
	return err
}

// convertSpellArraysToJsonb переводит колонки-массивы заклинаний в jsonb.
// Тип Properties сериализуется в JSON (["a","b"]), что несовместимо с text[],
// но идеально ложится на jsonb. Идемпотентно: jsonb->jsonb через to_jsonb тоже валиден.
func convertSpellArraysToJsonb(db *sql.DB) error {
	cols := []string{"classes", "subclasses", "save_types", "tags"}
	for _, col := range cols {
		query := fmt.Sprintf(
			"ALTER TABLE spells ALTER COLUMN %s TYPE JSONB USING to_jsonb(%s)", col, col)
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to convert spells.%s to jsonb: %w", col, err)
		}
	}
	return nil
}

// widenSpellTextColumns расширяет текстовые колонки заклинаний до TEXT.
func widenSpellTextColumns(db *sql.DB) error {
	cols := []string{"casting_time", "range", "duration", "area"}
	for _, col := range cols {
		if _, err := db.Exec(fmt.Sprintf("ALTER TABLE spells ALTER COLUMN %s TYPE TEXT", col)); err != nil {
			return fmt.Errorf("failed to widen spells.%s: %w", col, err)
		}
	}
	return nil
}

// revertSpellArraysToTextArray возвращает колонки в text[] (откат).
func revertSpellArraysToTextArray(db *sql.DB) error {
	cols := []string{"classes", "subclasses", "save_types", "tags"}
	for _, col := range cols {
		query := fmt.Sprintf(
			"ALTER TABLE spells ALTER COLUMN %s TYPE TEXT[] USING ARRAY(SELECT jsonb_array_elements_text(%s))", col, col)
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to revert spells.%s to text[]: %w", col, err)
		}
	}
	return nil
}

// addCardMastery — свойство искусности оружия (Weapon Mastery, PHB 2024).
// Хранит id эффекта-мастерства (EFFECT-0248..0255, type='Эффект мастерства') — структурная
// связь вместо текстовой ссылки [[Мастерство|concept:weapon_mastery]] в description.
// Значение — UUID эффекта, поэтому varchar(64) без FK (эффекты живут в своей таблице,
// жёсткий FK сломал бы импорт/сиды при частичной выгрузке).
func addCardMastery(db *sql.DB) error {
	queries := []string{
		"ALTER TABLE cards ADD COLUMN IF NOT EXISTS mastery VARCHAR(64)",
		"CREATE INDEX IF NOT EXISTS idx_cards_mastery ON cards(mastery)",
	}
	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

func removeCardMastery(db *sql.DB) error {
	queries := []string{
		"DROP INDEX IF EXISTS idx_cards_mastery",
		"ALTER TABLE cards DROP COLUMN IF EXISTS mastery",
	}
	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

// nameEnTables — все каталожные сущности с пользовательским названием.
// Имя колонки name_en, а не original_name: name_en — конвенция проекта (canon-JSON name_ru/name_en),
// а original_name уже занято на image_library в другом смысле (имя загруженного файла).
var nameEnTables = []string{
	"cards", "actions", "effects", "spells",
	"feats", "backgrounds", "races", "classes",
	"resources", "variables", "concepts",
}

// addNameEn — оригинальное (английское) название сущности. Nullable: у самодельного
// контента оригинала может не быть, и это нормальное состояние, а не ошибка.
func addNameEn(db *sql.DB) error {
	for _, table := range nameEnTables {
		query := fmt.Sprintf("ALTER TABLE %s ADD COLUMN IF NOT EXISTS name_en VARCHAR(255)", table)
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}

func removeNameEn(db *sql.DB) error {
	for _, table := range nameEnTables {
		query := fmt.Sprintf("ALTER TABLE %s DROP COLUMN IF EXISTS name_en", table)
		if _, err := db.Exec(query); err != nil {
			return fmt.Errorf("failed to execute query '%s': %w", query, err)
		}
	}
	return nil
}
