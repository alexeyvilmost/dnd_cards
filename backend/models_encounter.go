package main

import (
	"time"

	"github.com/google/uuid"
)

// Encounter — серверная сущность боя (источник истины для онлайн-боёв на несколько
// устройств/аккаунтов). Хранит общее состояние (комбатанты + раунд/ход) в state jsonb
// и монотонный seq (номер версии). Изменения приходят от клиентов (client-authoritative-
// relay): сервер применяет op, увеличивает seq, пишет в encounter_events (журнал для
// докачки по ?since=) и рассылает через pg_notify → SSE подписчикам (см. EncounterHub).
type Encounter struct {
	ID            uuid.UUID  `json:"id" gorm:"type:uuid;primary_key;default:gen_random_uuid()"`
	Name          string     `json:"name" gorm:"not null"`
	OwnerUserID   uuid.UUID  `json:"owner_user_id" gorm:"type:uuid;not null"`
	MemberUserIDs Properties `json:"member_user_ids" gorm:"type:jsonb"` // uuid-строки участников
	State         *JSONMap   `json:"state" gorm:"type:jsonb"`           // {combatants:[...], round, activeIndex}
	Seq           int64      `json:"seq" gorm:"not null;default:0"`
	CreatedAt     time.Time  `json:"created_at"`
	UpdatedAt     time.Time  `json:"updated_at"`
}

func (Encounter) TableName() string { return "encounters" }

// EncounterEvent — append-only журнал изменений боя (для реплея по ?since= и Last-Event-ID).
type EncounterEvent struct {
	ID          uuid.UUID `json:"id" gorm:"type:uuid;primary_key;default:gen_random_uuid()"`
	EncounterID uuid.UUID `json:"encounter_id" gorm:"type:uuid;not null;index"`
	Seq         int64     `json:"seq" gorm:"not null"`
	Payload     *JSONMap  `json:"payload" gorm:"type:jsonb"`
	CreatedAt   time.Time `json:"created_at"`
}

func (EncounterEvent) TableName() string { return "encounter_events" }

// --- запросы ---

type CreateEncounterRequest struct {
	Name       string    `json:"name"`
	CreationID uuid.UUID `json:"creation_id"`
}

// JoinEncounterRequest carries a short-lived capability only for a caller who
// is not already a participant/controller. Existing participant and legacy
// character-controller repair paths remain idempotent without a token.
type JoinEncounterRequest struct {
	InviteToken string `json:"invite_token"`
}

type EncounterInviteResponse struct {
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expires_at"`
}

// CombatantPatch — частичное изменение комбатанта: shallow-merge полей Set в объект по ActorID.
type CombatantPatch struct {
	ActorID string  `json:"actor_id" binding:"required"`
	Set     JSONMap `json:"set"`
}

// BattleLogEntry — структурированная запись журнала боя. Message идёт в общий журнал боя
// (панель на доске). Если задан TargetCharacterID — сервер пишет Payload (EngineEvent) в
// журнал персонажа (character_events), чтобы «всё, что взаимодействует с персонажем, даже
// извне, логировалось у него». Payload.type должен совпадать с Type (контракт describeEngineEvent).
type BattleLogEntry struct {
	Message           string  `json:"message"`
	TargetCharacterID string  `json:"targetCharacterId"`
	Type              string  `json:"type"`
	Payload           JSONMap `json:"payload"`
}

// ApplyRequest — атомарная операция над боем (client-authoritative-relay).
// Патчи/добавления/удаления комбатантов + смена раунда/хода + журнал.
// Сервер применяет всё, бампит seq, write-through боевого состояния в листы персонажей,
// пишет журналы (боя + персонажей) и шлёт подписчикам.
type ApplyRequest struct {
	// Assigned only by the server, never deserialized from a request.
	summonOrder []string
	CommandID      *uuid.UUID            `json:"command_id,omitempty"`
	RevokeUserID   *uuid.UUID            `json:"revoke_user_id,omitempty"`
	AssignCreature *EncounterControl     `json:"assign_creature,omitempty"`
	Decision       *EncounterDecision    `json:"decision,omitempty"`
	Sheet          *EncounterSheetChange `json:"sheet,omitempty"`
	Interaction    *EncounterInteraction `json:"interaction,omitempty"`
	// ExpectedSeq is the encounter snapshot version the caller used to build
	// this operation. It is required by Apply and compared while the encounter
	// row is locked, before any state, journal, or CharacterV3 mutation.
	ExpectedSeq *int64                   `json:"expected_seq"`
	Patches     []CombatantPatch         `json:"patches"`
	Add         []map[string]interface{} `json:"add"`
	Remove      []string                 `json:"remove"`
	Round       *int                     `json:"round"`
	ActiveIndex *int                     `json:"active_index"`
	Events      []interface{}            `json:"events"` // legacy: свободные строки журнала боя
	Log         []BattleLogEntry         `json:"log"`    // структурированный журнал (боя + персонажей)
}

type EncounterControl struct {
	ActorID          string     `json:"actor_id"`
	ControllerUserID *uuid.UUID `json:"controller_user_id"`
}

// Private sheet fields accompany one combatant patch. HP, temporary HP and
// effects have only one representation: the combatant patch.
type EncounterSheetChange struct {
	CharacterID uuid.UUID                    `json:"character_id"`
	Patch       PatchCharacterRuntimeRequest `json:"patch"`
}

type EncounterDecision struct {
	ActorID        string                   `json:"actor_id"`
	PendingID      string                   `json:"pending_id"`
	Field          string                   `json:"field"`
	Costs          map[string]EncounterCost `json:"costs,omitempty"`
	PreviousLedger JSONMap                  `json:"previous_ledger,omitempty"`
	Ledger         JSONMap                  `json:"ledger,omitempty"`
}

type EncounterCost struct {
	Before int `json:"before"`
	After  int `json:"after"`
}
