package migrations

import (
	"bytes"
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"reflect"
	"slices"
	"time"
)

const retirement302Version = "302_retire_legacy_characters"

// This is the single reviewed SQL source. Only the separate explicit retirement
// command can execute it; startup and the additive executor never register it.
//
//go:embed data/retire-legacy-characters-302.sql
var retirement302Source []byte

func RetirementMigrationIdentity() MigrationIdentity {
	return MigrationIdentity{ID: retirement302Version, Checksum: hashBytes(retirement302Source)}
}

type RetirementPreimage struct {
	Rows   int64  `json:"rows"`
	SHA256 string `json:"sha256"`
}
type RetirementRequest struct {
	SchemaVersion            int                           `json:"schemaVersion"`
	Kind                     string                        `json:"kind"`
	BackupHash               string                        `json:"backupHash"`
	ArchiveRestoreReportHash string                        `json:"archiveRestoreReportHash"`
	AcceptedRollbackPairHash string                        `json:"acceptedRollbackPairHash"`
	Preimages                map[string]RetirementPreimage `json:"preimages"`
}
type ReleaseRetirementInspectionRequest struct {
	SchemaVersion                   int                 `json:"schemaVersion"`
	Kind                            string              `json:"kind"`
	ReleaseID                       string              `json:"releaseId"`
	ExpectedCurrent                 []MigrationIdentity `json:"expectedCurrent"`
	SQLSourceHash                   string              `json:"sqlSourceHash"`
	ExpectedAdditiveSchemaProofHash string              `json:"expectedAdditiveSchemaProofHash"`
	ReceiptHash                     string              `json:"receiptHash"`
	Retirement                      RetirementRequest   `json:"retirement"`
	CandidateSourceCommit           string              `json:"candidateSourceCommit"`
	CandidateInputFingerprint       string              `json:"candidateInputFingerprint"`
}
type ReleaseRetirementInspectionResult struct {
	SchemaVersion       int      `json:"schemaVersion"`
	Status              string   `json:"status"`
	ReleaseID           string   `json:"releaseId"`
	ObservedVersions    []string `json:"observedVersions"`
	SQLSourceHash       string   `json:"sqlSourceHash"`
	ReceiptHash         string   `json:"receiptHash"`
	SchemaProofHash     string   `json:"schemaProofHash"`
	Applied             []string `json:"applied"`
	RollbackReadersSafe bool     `json:"rollbackReadersSafe"`
}
type retirementReceipt struct {
	Kind                    string            `json:"kind"`
	Request                 RetirementRequest `json:"request"`
	RetainedInventoriesHash string            `json:"retainedInventoriesHash"`
	RetainedItemsHash       string            `json:"retainedItemsHash"`
}

func validRetirementRequest(request RetirementRequest) bool {
	if request.SchemaVersion != 1 || request.Kind != "retire-character-generations-302" ||
		!validIdentityHash(request.BackupHash) || !validIdentityHash(request.ArchiveRestoreReportHash) || !validIdentityHash(request.AcceptedRollbackPairHash) || len(request.Preimages) != 4 {
		return false
	}
	for _, key := range []string{"characters", "characters_v2", "retired_inventories", "retired_items"} {
		row, ok := request.Preimages[key]
		if !ok || row.Rows < 0 || !validIdentityHash(row.SHA256) {
			return false
		}
	}
	return true
}
func decodeRetirementReceipt(raw []byte) (retirementReceipt, error) {
	var receipt retirementReceipt
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&receipt) != nil || decoder.Decode(new(any)) != io.EOF || receipt.Kind != "retired-character-generations-receipt" ||
		!validRetirementRequest(receipt.Request) || !validIdentityHash("sha256:"+receipt.RetainedInventoriesHash) || !validIdentityHash("sha256:"+receipt.RetainedItemsHash) {
		return receipt, errors.New("invalid retained retirement receipt")
	}
	return receipt, nil
}

// Read-only observation of an already completed retirement. The caller must
// separately validate the actual backup/archive/reader-pair artifacts; hashes
// here bind that accepted request and do not assert their external existence.
func (m *Migrator) InspectReleaseRetirement(ctx context.Context, request ReleaseRetirementInspectionRequest) (result ReleaseRetirementInspectionResult, runErr error) {
	if request.SchemaVersion != 1 || request.Kind != "inspect-character-retirement-302" || request.ReleaseID == "" ||
		request.SQLSourceHash != RetirementMigrationIdentity().Checksum || !validIdentityHash(request.ExpectedAdditiveSchemaProofHash) || !validIdentityHash(request.ReceiptHash) || !validRetirementRequest(request.Retirement) {
		return result, errors.New("invalid retirement inspection request")
	}
	identities, err := identityMap(request.ExpectedCurrent)
	if err != nil || identities[retirement302Version] != request.SQLSourceHash {
		return result, errors.New("exact retirement migration identity required")
	}
	// Validate the complete ordinary registry with 302 removed. This retains
	// historical ID-only provenance and rejects every other unknown migration.
	var ordinary []MigrationIdentity
	for _, row := range request.ExpectedCurrent {
		if row.ID != retirement302Version {
			ordinary = append(ordinary, row)
		}
	}
	// Historical retirement receipts predate later additive tables. Supply
	// their exact identities for registry validation only, never for writes.
	target := ordinary
	for _, row := range AdditiveMigrationIdentities() {
		if _, exists := identities[row.ID]; !exists && (row.ID == "308_handouts" || row.ID == "309_catalog_versions" || row.ID == "310_scenario_spells" || row.ID == "311_private_copies") {
			target = append(target, row)
		}
	}
	if _, _, err = validateReleaseMigrationRequest(ReleaseMigrationRequest{SchemaVersion: 1, ReleaseID: request.ReleaseID, ExpectedCurrent: ordinary, Target: target}); err != nil {
		return result, errors.New("unsupported pre-retirement migration baseline")
	}
	connection, err := m.acquireAdvisoryLock(ctx)
	if err != nil {
		return result, errors.New("retirement inspection lock unavailable")
	}
	defer func() {
		releaseCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if releaseAdvisoryLock(releaseCtx, connection) != nil && runErr == nil {
			runErr = errors.New("retirement inspection lock release failed")
		}
	}()
	tx, err := connection.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return result, errors.New("retirement inspection transaction unavailable")
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s'; SET LOCAL TimeZone='UTC'"); err != nil {
		return result, errors.New("retirement inspection configuration failed")
	}
	observed, err := observedVersions(ctx, tx)
	if err != nil || !reflect.DeepEqual(observed, sortedIdentityIDs(identities)) {
		return result, errors.New("retirement ledger differs from accepted migration set")
	}
	proof, err := retirementStructureProof(ctx, tx, observed, &request)
	if err != nil {
		return result, err
	}
	// Preserve the conservative pre-expansion reader observation. Current
	// writer compatibility is proved separately against the accepted image pair.
	readersSafe, err := oldReadersSafe(ctx, tx, false)
	if err != nil {
		return result, errors.New("retained old-reader observation failed")
	}
	if err = tx.Commit(); err != nil {
		return result, errors.New("retirement inspection outcome unknown")
	}
	return ReleaseRetirementInspectionResult{1, "verified", request.ReleaseID, observed, request.SQLSourceHash, request.ReceiptHash, proof, []string{}, readersSafe}, nil
}

// Reproduce a retirement proof for the precise ledger at the time of 302.
// The additive executor can only read this observation, never execute 302.
func retirementStructureProof(ctx context.Context, tx *sql.Tx, observed []string, request *ReleaseRetirementInspectionRequest) (string, error) {
	var guarded bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM pg_class WHERE oid=to_regclass('schema_migrations') AND relkind='r' AND NOT relrowsecurity AND NOT relforcerowsecurity AND NOT relispartition)
	 AND NOT EXISTS(SELECT 1 FROM pg_rewrite WHERE ev_class=to_regclass('schema_migrations') AND rulename<>'_RETURN')
	 AND NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('schema_migrations') AND NOT tgisinternal)`).Scan(&guarded); err != nil || !guarded {
		return "", errors.New("unguarded retirement ledger")
	}
	var raw []byte
	if err := tx.QueryRowContext(ctx, "SELECT description FROM schema_migrations WHERE version=$1", retirement302Version).Scan(&raw); err != nil || request != nil && hashBytes(raw) != request.ReceiptHash {
		return "", errors.New("retirement receipt differs from accepted observation")
	}
	receipt, err := decodeRetirementReceipt(raw)
	if err != nil || request != nil && !reflect.DeepEqual(receipt.Request, request.Retirement) {
		return "", errors.New("retirement receipt belongs to another request")
	}
	additive, err := captureAdditiveSchema(ctx, tx)
	if err != nil {
		return "", errors.New("retained additive schema observation failed")
	}
	if !slices.Contains(observed, "308_handouts") {
		delete(additive, "handouts")
	}
	if !slices.Contains(observed, "309_catalog_versions") {
		delete(additive, "catalog_versions")
		delete(additive, "version_functions")
		delete(additive, "version_triggers")
	}
	if !slices.Contains(observed, "310_scenario_spells") {
		delete(additive, "scenario_spell_repairs")
	}
	if !slices.Contains(observed, "311_private_copies") {
		delete(additive, "private_copies")
	}
	additiveProof, err := json.Marshal(additive)
	if err != nil || request != nil && hashBytes(additiveProof) != request.ExpectedAdditiveSchemaProofHash {
		return "", errors.New("retained additive schema differs from accepted proof")
	}
	// These are current structural facts. The retained row hashes in the receipt
	// describe the atomic transition; normal V3 play may change rows afterwards.
	var structure bool
	if err = tx.QueryRowContext(ctx, `SELECT to_regclass('characters') IS NULL AND to_regclass('characters_v2') IS NULL
	 AND NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('inventories') AND attname='character_id' AND NOT attisdropped)
	 AND (SELECT count(*)=3 FROM pg_class WHERE oid IN (to_regclass('characters_v3'),to_regclass('inventories'),to_regclass('inventory_items')) AND relkind='r' AND NOT relrowsecurity AND NOT relforcerowsecurity AND NOT relispartition)
	 AND NOT EXISTS(SELECT 1 FROM inventories WHERE type='character')`).Scan(&structure); err != nil || !structure {
		return "", errors.New("retirement schema has legacy or missing objects")
	}
	var schema []byte
	if err = tx.QueryRowContext(ctx, `SELECT coalesce(jsonb_agg(jsonb_build_array(c.relname,a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attidentity,a.attgenerated) ORDER BY c.relname,a.attnum),'[]'::jsonb)::text FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped WHERE c.oid IN (to_regclass('characters_v3'),to_regclass('inventories'),to_regclass('inventory_items'))`).Scan(&schema); err != nil {
		return "", errors.New("retirement schema observation failed")
	}
	proof := struct {
		SQLSourceHash           string          `json:"sqlSourceHash"`
		ReceiptHash             string          `json:"receiptHash"`
		Versions                []string        `json:"versions"`
		Structure               json.RawMessage `json:"structure"`
		AdditiveSchemaProofHash string          `json:"additiveSchemaProofHash"`
	}{RetirementMigrationIdentity().Checksum, hashBytes(raw), observed, schema, hashBytes(additiveProof)}
	encoded, err := json.Marshal(proof)
	if err != nil {
		return "", errors.New("retirement proof encoding failed")
	}
	return hashBytes(encoded), nil
}

// Used by metadata consumers to distinguish support from executable startup
// migrations. This identity never appears in registryVersions/GetAllMigrations.
func RetirementSupportedMigrationIDs() []string { return []string{retirement302Version} }
