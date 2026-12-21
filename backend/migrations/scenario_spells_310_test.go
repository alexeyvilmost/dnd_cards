package migrations

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestReleaseAdditiveCatalogAfterInstalledHandouts(t *testing.T) {
	db, req := releaseFixture(t)
	ctx := context.Background()
	m := NewMigrator(db)
	var before, expansion []MigrationIdentity
	for _, row := range req.Target {
		switch row.ID {
		case "309_catalog_versions", "310_scenario_spells", "311_private_copies":
			expansion = append(expansion, row)
		default:
			before = append(before, row)
		}
	}
	for _, migration := range additiveRegistry() {
		if migration.id == expansion[0].ID {
			break
		}
		if err := migration.up(db); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec("INSERT INTO schema_migrations(version) VALUES($1)", migration.id); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec(`CREATE TABLE inventories(id int PRIMARY KEY,type text);
  CREATE TABLE inventory_items(id int PRIMARY KEY);
  INSERT INTO users VALUES('12345678-1234-1234-1234-123456789abc');
  INSERT INTO handouts(id,owner_id,name,document) VALUES ('22345678-1234-1234-1234-123456789abc','12345678-1234-1234-1234-123456789abc','retained','{}')`); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(retirementReceipt{"retired-character-generations-receipt", testRetirementRequest(), strings.Repeat("a", 64), strings.Repeat("c", 64)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("INSERT INTO schema_migrations(version,description) VALUES($1,$2)", retirement302Version, string(raw)); err != nil {
		t.Fatal(err)
	}
	before = append(before, RetirementMigrationIdentity())
	var observed []string
	for _, row := range before {
		if row.ID != "308_handouts" {
			observed = append(observed, row.ID)
		}
	}
	slices.Sort(observed)
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	proof, err := retirementStructureProof(ctx, tx, observed, nil)
	tx.Rollback()
	if err != nil {
		t.Fatal(err)
	}
	req.Kind = catalogExpansionKind
	req.RetirementProofHash = proof
	req.ExpectedCurrent = before
	req.Target = append(slices.Clone(before), expansion...)
	for _, change := range []func(*ReleaseMigrationRequest){
		func(r *ReleaseMigrationRequest) { r.RetirementProofHash = "" },
		func(r *ReleaseMigrationRequest) { r.RetirementProofHash = "sha256:" + strings.Repeat("0", 64) },
		func(r *ReleaseMigrationRequest) { r.Target = r.Target[:len(r.Target)-1] },
		func(r *ReleaseMigrationRequest) {
			r.Target[len(r.Target)-1].Checksum = "sha256:" + strings.Repeat("0", 64)
		},
	} {
		bad := req
		bad.Target = slices.Clone(req.Target)
		change(&bad)
		if _, err = m.RunReleaseAdditive(ctx, bad); err == nil {
			t.Fatal("unreviewed expansion accepted")
		}
	}
	failure := errors.New("stop before third ledger entry")
	attempts := 0
	if _, err = m.runReleaseAdditive(ctx, req, func() error {
		attempts++
		if attempts == 3 {
			return failure
		}
		return nil
	}); !errors.Is(err, failure) {
		t.Fatal(err)
	}
	var ok bool
	if err = db.QueryRow(`SELECT to_regclass('catalog_versions') IS NULL AND to_regclass('scenario_spell_repairs') IS NULL AND to_regclass('private_copies') IS NULL
  AND NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version IN ('309_catalog_versions','310_scenario_spells','311_private_copies'))`).Scan(&ok); err != nil || !ok {
		t.Fatal("partial expansion", err)
	}
	result, err := m.RunReleaseAdditive(ctx, req)
	if err != nil || !reflect.DeepEqual(result.Applied, []string{"309_catalog_versions", "310_scenario_spells", "311_private_copies"}) || !result.RollbackReadersSafe {
		t.Fatal(result.Applied, err)
	}
	for _, run := range []func(context.Context, ReleaseMigrationRequest) (ReleaseMigrationResult, error){m.InspectReleaseAdditive, m.RunReleaseAdditive} {
		r, err := run(ctx, req)
		if err != nil || len(r.Applied) != 0 || r.SchemaProofHash != result.SchemaProofHash {
			t.Fatal("repeat failed", err)
		}
	}
	if err = db.QueryRow(`SELECT EXISTS(SELECT 1 FROM handouts WHERE name='retained') AND NOT EXISTS(SELECT 1 FROM scenario_spell_repairs)
 AND EXISTS(SELECT 1 FROM schema_migrations WHERE version=$1 AND description=$2)`, retirement302Version, string(raw)).Scan(&ok); err != nil || !ok {
		t.Fatal("baseline changed", err)
	}
	if _, err = db.Exec("ALTER TABLE spells DISABLE TRIGGER catalog_versions_capture"); err != nil {
		t.Fatal(err)
	}
	if _, err = m.InspectReleaseAdditive(ctx, req); err == nil {
		t.Fatal("disabled version trigger accepted")
	}
}

func TestScenarioSpellAtomicReviewedChanges(t *testing.T) {
	db, req := releaseFixture(t)
	ctx := context.Background()
	if _, err := NewMigrator(db).RunReleaseAdditive(ctx, req); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`ALTER TABLE spells ADD COLUMN card_number text, ADD COLUMN concentration boolean DEFAULT true, ADD COLUMN deleted_at timestamptz, ADD COLUMN updated_at timestamptz;
 CREATE FUNCTION clear_review() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.support='{"status":"not_verified"}';RETURN NEW;END $$;
 CREATE TRIGGER clear_review BEFORE UPDATE OF mechanics ON spells FOR EACH ROW EXECUTE FUNCTION clear_review();
 INSERT INTO spells(id,card_number,mechanics,support) SELECT lpad(i::text,32,'0')::uuid,i::text,'{"mode":"old"}','{"status":"not_verified","reason":"old"}' FROM generate_series(1,8) i;`); err != nil {
		t.Fatal(err)
	}
	var plan []byte
	if err := db.QueryRow(`SELECT jsonb_agg(jsonb_build_object('id',id,'card_number',card_number,'before',encode(sha256(convert_to(mechanics::text,'UTF8')),'hex'),
 'after',encode(sha256(convert_to('{"mode":"new"}'::jsonb::text,'UTF8')),'hex'),'edits','[{"path":"mode","value":"new"}]'::jsonb) ORDER BY id) FROM spells`).Scan(&plan); err != nil {
		t.Fatal(err)
	}
	attempt := func(before string, expected int, wantError bool) {
		t.Helper()
		tx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		if _, err = tx.Exec("SET LOCAL boh.catalog_change='migration'"); err != nil {
			t.Fatal(err)
		}
		if before != "" {
			if _, err = tx.Exec(before); err != nil {
				t.Fatal(err)
			}
		}
		n, err := repairScenarioSpellsOn(ctx, tx, plan)
		if (err != nil) != wantError || n != expected {
			t.Fatalf("changed %d: %v", n, err)
		}
		if !wantError {
			if err = tx.Commit(); err != nil {
				t.Fatal(err)
			}
		}
	}
	attempt(`UPDATE spells SET support='{"status":"not_verified","mechanics_locked":true}' WHERE card_number='8'`, 0, true)
	attempt(`UPDATE spells SET support='{"status":"verified"}' WHERE card_number='8'`, 0, true)
	attempt(`UPDATE spells SET mechanics='{"mode":"edited"}' WHERE card_number='8'`, 0, true)
	attempt(`UPDATE spells SET deleted_at=now() WHERE card_number='8'`, 0, true)
	attempt("", 8, false)
	attempt("", 0, false)
	var ok bool
	if err := db.QueryRow(`SELECT (SELECT count(*)=8 FROM spells WHERE mechanics->>'mode'='new') AND
  (SELECT count(*)=8 FROM catalog_versions WHERE kind='migration')`).Scan(&ok); err != nil || !ok {
		t.Fatal("unexpected postimage or history", err)
	}
}
