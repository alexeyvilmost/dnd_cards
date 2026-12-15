package migrations

import "database/sql"

func addHandouts308(db *sql.DB) error { return addHandouts308On(db) }

func addHandouts308On(db additiveExecer) error {
	_, err := db.Exec(`CREATE TABLE IF NOT EXISTS handouts (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 name varchar(300) NOT NULL, public boolean NOT NULL DEFAULT false,
 document jsonb NOT NULL CHECK(jsonb_typeof(document) = 'object'),
 revision bigint NOT NULL DEFAULT 1 CHECK(revision > 0),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz);
 CREATE INDEX IF NOT EXISTS handouts_owner_updated ON handouts(owner_id,updated_at DESC);
 CREATE INDEX IF NOT EXISTS handouts_public_updated ON handouts(updated_at DESC) WHERE public AND deleted_at IS NULL;`)
	return err
}
