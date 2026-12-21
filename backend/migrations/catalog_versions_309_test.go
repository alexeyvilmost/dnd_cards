package migrations

import (
	"testing"
)

func TestCatalogVersions309HistoryIsAtomicPrivateAndAppendOnly(t *testing.T) {
	db := openIsolatedPostgresSchema(t, "CANONICAL_RUNTIME_TEST_DSN")
	if _, err := db.Exec(`CREATE TABLE spells(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), author text, name text, mechanics jsonb, image_url text, support jsonb, deleted_at timestamptz);
 CREATE TABLE passive_presentations(key text PRIMARY KEY, name text, enabled_description text, version integer);
 INSERT INTO spells(author,name,mechanics,image_url) SELECT 'initial','before','{"value":1}','private' FROM generate_series(1,8);`); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if err := addCatalogVersions309(db); err != nil {
			t.Fatal(err)
		}
	}
	count := func(want int) {
		t.Helper()
		var n int
		if err := db.QueryRow("SELECT count(*) FROM catalog_versions").Scan(&n); err != nil || n != want {
			t.Fatalf("history count %v want %v: %v", n, want, err)
		}
	}
	count(0)
	if _, err := db.Exec(`BEGIN; UPDATE spells SET name='abort'; ROLLBACK;`); err != nil {
		t.Fatal(err)
	}
	count(0)
	if _, err := db.Exec(`BEGIN; SET LOCAL boh.catalog_change='migration'; UPDATE spells SET mechanics='{"value":2}'; COMMIT;
 UPDATE spells SET image_url='different',support='{"status":"verified"}';`); err != nil {
		t.Fatal(err)
	}
	count(16)
	var valid bool
	if err := db.QueryRow(`SELECT pg_get_serial_sequence('catalog_versions','version_id') IS NULL
 AND bool_and(entity_order=revision AND pg_typeof(version_id)='uuid'::regtype) FROM catalog_versions`).Scan(&valid); err != nil || !valid {
		t.Fatalf("aborted writes must leave no sequence or version gap: %v", err)
	}
	if err := db.QueryRow(`SELECT count(DISTINCT entity_id)=8 AND bool_and(entity_type='spell' AND NOT snapshot ?| ARRAY['author','image_url','support','id']
 AND ((kind='baseline' AND revision=1 AND snapshot#>>'{mechanics,value}'='1') OR
 (kind='migration' AND revision=2 AND changed_fields=ARRAY['mechanics'] AND snapshot#>>'{mechanics,value}'='2'))) FROM catalog_versions`).Scan(&valid); err != nil || !valid {
		t.Fatalf("incomplete preimages: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO passive_presentations VALUES ('ward','Guard','On',1);
 UPDATE passive_presentations SET version=2;
 UPDATE passive_presentations SET enabled_description='Active',version=3;
 UPDATE spells SET author='replacement';
 UPDATE spells SET deleted_at=now();
 DELETE FROM spells;`); err != nil {
		t.Fatal(err)
	}
	count(34)
	if err := db.QueryRow(`SELECT bool_and(n=last_id) FROM (SELECT count(*) n,max(entity_order) last_id
 FROM catalog_versions GROUP BY entity_type,entity_id) groups`).Scan(&valid); err != nil || !valid {
		t.Fatalf("catalog ordering did not survive ownership change: %v", err)
	}
	if err := db.QueryRow(`SELECT count(DISTINCT generation)=17 AND count(*) FILTER(WHERE kind='delete')=8 AND count(*) FILTER(WHERE kind='create')=9
 AND count(*) FILTER(WHERE entity_type='passive' AND entity_id='ward')=2 FROM catalog_versions`).Scan(&valid); err != nil || !valid {
		t.Fatalf("ownership isolation: %v", err)
	}
	for _, statement := range []string{"UPDATE catalog_versions SET snapshot='{}'", "DELETE FROM catalog_versions", "TRUNCATE catalog_versions",
		`INSERT INTO catalog_versions(entity_type,entity_id,entity_order,generation,revision,kind,snapshot,changed_fields) VALUES('spell','fake',1,gen_random_uuid(),1,'edit','{}','{}')`} {
		if _, err := db.Exec(statement); err == nil {
			t.Fatalf("accepted %s", statement)
		}
	}
	count(34)
}
