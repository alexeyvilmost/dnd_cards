package migrations

import "database/sql"

func addPrivateCopies311(db *sql.DB) error { return addPrivateCopies311On(db) }

// A tombstone keeps the revision after a user deletes a copy. A stale browser
// cannot silently upload the old version again. A character's permanent removal
// discards its lab and sheet documents, including their tombstones.
func addPrivateCopies311On(db additiveExecer) error {
	_, err := db.Exec(`CREATE TABLE IF NOT EXISTS private_copies (
 owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('sheet','lab','library','handouts')),
 scope text NOT NULL CHECK(CASE WHEN kind IN ('sheet','lab') THEN scope=scope::uuid::text ELSE scope='self' END),
 character_id uuid GENERATED ALWAYS AS (CASE WHEN kind IN ('lab','sheet') THEN scope::uuid END) STORED
    REFERENCES characters_v3(id) ON DELETE CASCADE,
 revision bigint NOT NULL CHECK(revision>0),
 document jsonb CHECK(jsonb_typeof(document)='object'),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(owner_id,kind,scope));
 CREATE INDEX IF NOT EXISTS private_copies_character ON private_copies(character_id) WHERE character_id IS NOT NULL;`)
	return err
}
