package migrations

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
)

func TestHandoutMigration308IsRepeatableAndRetainsDocuments(t *testing.T) {
	db := openIsolatedPostgresSchema(t, "HANDOUT_TEST_DSN")
	if _, err := db.Exec(`CREATE TABLE users(id uuid PRIMARY KEY);INSERT INTO users VALUES ('12345678-1234-1234-1234-123456789abc');`); err != nil {
		t.Fatal(err)
	}
	if err := addHandouts308(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO handouts(id,owner_id,name,document) VALUES ('22345678-1234-1234-1234-123456789abc','12345678-1234-1234-1234-123456789abc','Памятка','{"version":1}');`); err != nil {
		t.Fatal(err)
	}
	if err := addHandouts308(db); err != nil {
		t.Fatal(err)
	}
	var name string
	if err := db.QueryRow("SELECT name FROM handouts").Scan(&name); err != nil || name != "Памятка" {
		t.Fatal("document lost", err)
	}
}

func TestHandoutMigration308AfterRecordedRetirement(t *testing.T) {
	db, request := releaseFixture(t)
	ctx := context.Background()
	m := NewMigrator(db)
	if _, err := m.RunReleaseAdditive(ctx, request); err != nil {
		t.Fatal(err)
	}
	// Recreate the deployed predecessor with compact writes and the original
	// read-only retirement receipt. Never execute retirement from the new path.
	if _, err := db.Exec(`DROP TABLE handouts; DELETE FROM schema_migrations WHERE version='308_handouts';
		CREATE TABLE inventories(id int PRIMARY KEY,type text);
		CREATE TABLE inventory_items(id int PRIMARY KEY);
		INSERT INTO character_runtime_commands(id,response,response_version,response_payload,response_sha256,response_length)
		VALUES(2,'{}',2,'x',repeat('a',64),1);`); err != nil {
		t.Fatal(err)
	}
	retirement := testRetirementRequest()
	raw, err := json.Marshal(retirementReceipt{"retired-character-generations-receipt", retirement, strings.Repeat("a", 64), strings.Repeat("c", 64)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("INSERT INTO schema_migrations(version,description) VALUES($1,$2)", retirement302Version, string(raw)); err != nil {
		t.Fatal(err)
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	additive, err := captureAdditiveSchema(ctx, tx)
	tx.Rollback()
	if err != nil {
		t.Fatal(err)
	}
	delete(additive, "handouts")
	proof, err := json.Marshal(additive)
	if err != nil {
		t.Fatal(err)
	}
	var baseline []MigrationIdentity
	var expansion MigrationIdentity
	for _, row := range request.Target {
		if row.ID == "308_handouts" {
			expansion = row
		} else {
			baseline = append(baseline, row)
		}
	}
	baseline = append(baseline, RetirementMigrationIdentity())
	inspected, err := m.InspectReleaseRetirement(ctx, ReleaseRetirementInspectionRequest{
		SchemaVersion: 1, Kind: "inspect-character-retirement-302", ReleaseID: "recorded-302", ExpectedCurrent: baseline,
		SQLSourceHash: RetirementMigrationIdentity().Checksum, ReceiptHash: hashBytes(raw), Retirement: retirement, ExpectedAdditiveSchemaProofHash: hashBytes(proof),
	})
	if err != nil {
		t.Fatal(err)
	}
	request.Kind = "handouts-after-retirement"
	request.ExpectedCurrent = baseline
	request.Target = append(append([]MigrationIdentity{}, baseline...), expansion)
	request.RetirementProofHash = inspected.SchemaProofHash
	for _, change := range []func(*ReleaseMigrationRequest){
		func(r *ReleaseMigrationRequest) { r.Kind = "" },
		func(r *ReleaseMigrationRequest) { r.RetirementProofHash = "sha256:" + strings.Repeat("0", 64) },
		func(r *ReleaseMigrationRequest) { r.ExpectedCurrent = r.ExpectedCurrent[:len(r.ExpectedCurrent)-1] },
		func(r *ReleaseMigrationRequest) {
			r.Target[len(r.Target)-1].Checksum = "sha256:" + strings.Repeat("0", 64)
		},
		func(r *ReleaseMigrationRequest) {
			r.Target[len(r.Target)-2].Checksum = "sha256:" + strings.Repeat("0", 64)
		},
	} {
		bad := request
		bad.Target = append([]MigrationIdentity{}, request.Target...)
		change(&bad)
		if _, err := m.RunReleaseAdditive(ctx, bad); err == nil {
			t.Fatal("unbound handouts expansion accepted")
		}
	}
	failure := errors.New("stop before ledger")
	if _, err = m.runReleaseAdditive(ctx, request, func() error { return failure }); !errors.Is(err, failure) {
		t.Fatal("did not reach transaction boundary", err)
	}
	var absent bool
	if err = db.QueryRow("SELECT to_regclass('handouts') IS NULL").Scan(&absent); err != nil || !absent {
		t.Fatal("failed transaction leaked handouts", err)
	}
	first, err := m.RunReleaseAdditive(ctx, request)
	if err != nil || !reflect.DeepEqual(first.Applied, []string{"308_handouts"}) || !first.RollbackReadersSafe {
		t.Fatal("unexpected expansion", first.Applied, err)
	}
	if _, err = db.Exec(`INSERT INTO users VALUES('12345678-1234-1234-1234-123456789abc');
	INSERT INTO handouts(id,owner_id,name,document) VALUES ('22345678-1234-1234-1234-123456789abc','12345678-1234-1234-1234-123456789abc','retained','{}')`); err != nil {
		t.Fatal(err)
	}
	for _, run := range []func(context.Context, ReleaseMigrationRequest) (ReleaseMigrationResult, error){m.RunReleaseAdditive, m.InspectReleaseAdditive} {
		result, err := run(ctx, request)
		if err != nil || len(result.Applied) != 0 || result.SchemaProofHash != first.SchemaProofHash || !result.RollbackReadersSafe {
			t.Fatal("expansion replay differs", err)
		}
	}
	var retained bool
	if err = db.QueryRow(`SELECT (SELECT description=$1 FROM schema_migrations WHERE version=$2) AND EXISTS(SELECT 1 FROM handouts WHERE name='retained')`, string(raw), retirement302Version).Scan(&retained); err != nil || !retained {
		t.Fatal("receipt or document changed", err)
	}
	if _, err = db.Exec("UPDATE schema_migrations SET description=description||' ' WHERE version=$1", retirement302Version); err != nil {
		t.Fatal(err)
	}
	if _, err = m.InspectReleaseAdditive(ctx, request); err == nil {
		t.Fatal("receipt drift accepted")
	}
}
