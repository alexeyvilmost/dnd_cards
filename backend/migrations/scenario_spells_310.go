package migrations

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"time"
)

//go:embed data/scenario-spells-repair.json
var scenarioSpellPlan []byte

// The ordinary startup and pre-cutover paths install only the receipt schema.
// The reviewed catalog edit requires the separate, identity-bound command.
func addScenarioSpells310(db *sql.DB) error { return addScenarioSpells310On(db) }
func addScenarioSpells310On(db additiveExecer) error {
	_, err := db.Exec(`CREATE TABLE IF NOT EXISTS scenario_spell_repairs (
   manifest_hash text PRIMARY KEY CHECK (manifest_hash ~ '^sha256:[0-9a-f]{64}$'),
   release_id text NOT NULL,
   applied_at timestamptz NOT NULL DEFAULT now(),
   spell_count integer NOT NULL CHECK(spell_count=8),
   review_before jsonb NOT NULL CHECK(jsonb_typeof(review_before)='object'),
   changed integer NOT NULL CHECK(changed BETWEEN 0 AND 8)
 );
 CREATE OR REPLACE FUNCTION protect_scenario_spell_repairs() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN RAISE EXCEPTION 'Retain the catalog application receipt'; END $$;
 CREATE OR REPLACE TRIGGER scenario_spell_receipt_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON scenario_spell_repairs
 FOR EACH STATEMENT EXECUTE FUNCTION protect_scenario_spell_repairs();`)
	return err
}

func ScenarioSpellManifestHash() string { return hashBytes(scenarioSpellPlan) }

type ScenarioSpellResult struct {
	ManifestHash string `json:"manifestHash"`
	ReleaseID    string `json:"releaseId"`
	Changed      int    `json:"changed"`
	Replayed     bool   `json:"replayed"`
	DryRun       bool   `json:"dryRun"`
}

// The caller supplies only release metadata. No document, SQL, entity ID or
// content is accepted from stdin. Replay observes the receipt, never replacing
// later edits. The version trigger records both sides of each actual change.
func (m *Migrator) ApplyScenarioSpells(ctx context.Context, req CatalogPresentationRequest, dryRun bool) (result ScenarioSpellResult, runErr error) {
	if req.SchemaVersion != 1 || req.ReleaseID == "" || req.ManifestHash != ScenarioSpellManifestHash() {
		return result, errors.New("exact reviewed spell manifest required")
	}
	conn, err := m.acquireAdvisoryLock(ctx)
	if err != nil {
		return result, err
	}
	defer func() {
		release, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if releaseAdvisoryLock(release, conn) != nil && runErr == nil {
			runErr = errors.New("spell migration lock release outcome unknown")
		}
	}()
	tx, err := conn.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return result, err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='60s'; SET LOCAL boh.catalog_change='migration'`); err != nil {
		return result, err
	}
	var installed bool
	if err = tx.QueryRowContext(ctx, `SELECT count(*)=2 FROM schema_migrations WHERE version IN ('309_catalog_versions','310_scenario_spells')`).Scan(&installed); err != nil || !installed {
		return result, errors.New("catalog schema and history must be installed first")
	}
	if _, err = verifyAdditiveSchema(ctx, tx); err != nil {
		return result, err
	}
	result = ScenarioSpellResult{ManifestHash: req.ManifestHash, ReleaseID: req.ReleaseID, DryRun: dryRun}
	if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM scenario_spell_repairs WHERE manifest_hash=$1)", req.ManifestHash).Scan(&result.Replayed); err != nil {
		return result, err
	}
	if !result.Replayed {
		// Editing mechanics invalidates review. Keep the prior review data in
		// the server-only receipt, outside the user-visible version history.
		var reviews string
		if err = tx.QueryRowContext(ctx, `SELECT jsonb_object_agg(id::text,support)::text FROM spells
			WHERE id IN (SELECT (value->>'id')::uuid FROM jsonb_array_elements($1::jsonb))`, string(scenarioSpellPlan)).Scan(&reviews); err != nil {
			return result, err
		}
		if result.Changed, err = repairScenarioSpellsOn(ctx, tx, scenarioSpellPlan); err != nil {
			return result, err
		}
		if _, err = tx.ExecContext(ctx, "INSERT INTO scenario_spell_repairs(manifest_hash,release_id,spell_count,changed,review_before) VALUES($1,$2,8,$3,$4::jsonb)", req.ManifestHash, req.ReleaseID, result.Changed, reviews); err != nil {
			return result, err
		}
	}
	if dryRun {
		return result, tx.Rollback()
	}
	return result, tx.Commit()
}

func repairScenarioSpellsOn(ctx context.Context, tx *sql.Tx, plan []byte) (int, error) {
	var rows []struct {
		ID            string `json:"id"`
		CardNumber    string `json:"card_number"`
		Before, After string
		Edits         json.RawMessage
	}
	if err := json.Unmarshal(plan, &rows); err != nil || len(rows) != 8 {
		return 0, errors.New("invalid spell batch")
	}
	changed := 0
	var previous string
	for _, row := range rows {
		if row.ID <= previous || row.Before == row.After || !validIdentityHash("sha256:"+row.Before) || !validIdentityHash("sha256:"+row.After) {
			return 0, errors.New("invalid spell migration order or digest")
		}
		previous = row.ID
		var digest string
		var editable bool
		err := tx.QueryRowContext(ctx, `SELECT encode(sha256(convert_to(mechanics::jsonb::text,'UTF8')),'hex'),
     support->>'status'='not_verified' AND coalesce(support->>'mechanics_locked','false')='false'
     FROM spells WHERE id=$1::uuid AND card_number=$2 AND deleted_at IS NULL AND concentration IS TRUE FOR UPDATE`, row.ID, row.CardNumber).Scan(&digest, &editable)
		if err != nil {
			return 0, errors.New("missing or unavailable spell preimage")
		}
		if digest == row.After {
			continue
		}
		if digest != row.Before || !editable {
			return 0, errors.New("spell mechanics or review state changed")
		}
		var valid bool
		// Bound edits in manifest order. Re-read all fields after triggers and
		// require the new revision to be retained in the same transaction.
		err = tx.QueryRowContext(ctx, `WITH RECURSIVE original AS MATERIALIZED (SELECT * FROM spells WHERE id=$1::uuid),
   edits AS (SELECT value,ordinality FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY),
   steps(n,doc) AS (
    SELECT 0::bigint, mechanics::jsonb FROM original
    UNION ALL SELECT n+1,jsonb_set(doc,string_to_array(e.value->>'path',','),e.value->'value',true)
     FROM steps JOIN edits e ON e.ordinality=n+1
   ), revised AS (
    UPDATE spells SET mechanics=(SELECT doc FROM steps ORDER BY n DESC LIMIT 1), updated_at=now()
    WHERE id=$1::uuid RETURNING *
   )
   SELECT encode(sha256(convert_to(r.mechanics::jsonb::text,'UTF8')),'hex')=$3
    AND r.support='{"status":"not_verified"}'::jsonb
    AND (to_jsonb(r)-ARRAY['support','mechanics','updated_at'])=(to_jsonb(o)-ARRAY['support','mechanics','updated_at'])
   FROM revised r CROSS JOIN original o`, row.ID, string(row.Edits), row.After).Scan(&valid)
		if err != nil {
			return 0, err
		}
		if !valid {
			return 0, errors.New("unexpected spell postimage")
		}
		err = tx.QueryRowContext(ctx, `SELECT v.kind='migration' AND v.changed_fields=ARRAY['mechanics']::text[]
   AND encode(sha256(convert_to((v.snapshot->'mechanics')::text,'UTF8')),'hex')=$2
   AND EXISTS(SELECT 1 FROM catalog_versions old WHERE old.entity_type=v.entity_type AND old.entity_id=v.entity_id
    AND old.generation=v.generation AND old.revision=v.revision-1
    AND encode(sha256(convert_to((old.snapshot->'mechanics')::text,'UTF8')),'hex')=$3)
   FROM catalog_versions v WHERE entity_type='spell' AND entity_id=$1 ORDER BY entity_order DESC LIMIT 1`, row.ID, row.After, row.Before).Scan(&valid)
		if err != nil || !valid {
			return 0, errors.New("missing spell change history")
		}
		changed++
	}
	return changed, nil
}
