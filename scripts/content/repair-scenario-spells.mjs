import {readFileSync} from 'node:fs';
import {assertTestDsn} from '../testing/guards.mjs';

// Reviewed data, separate from gameplay rules. Hashes are SHA-256 over the
// UTF-8 bytes of PostgreSQL mechanics::jsonb::text on the catalog snapshot.
const rows = JSON.parse(readFileSync(new URL('../../backend/migrations/data/scenario-spells-repair.json', import.meta.url), 'utf8'));

// Available only in a disposable, runner-owned database. All changes and
// trigger effects are discarded with that database once the report is built.
export async function repairScenarioSpells(database, registry) {
  assertTestDsn(database.dsn, registry);
  const query = sql => database.query(sql, registry.runId, {sensitive:true});
  const owner = await query("SELECT current_database() || ':' || run_id FROM test_run_ownership;");
  if (owner.trim() !== registry.runId + ':' + registry.runId) throw Error('Scenario repair target is not runner-owned');
  const plans = Buffer.from(JSON.stringify(rows)).toString('hex');
  const result = await query(`
    BEGIN ISOLATION LEVEL REPEATABLE READ;
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '30s';
    DO $repair$
    DECLARE
      entry jsonb; edit jsonb; original public.spells%ROWTYPE; revised public.spells%ROWTYPE;
      digest text; patch jsonb; changed int := 0;
    BEGIN
      FOR entry IN SELECT value FROM jsonb_array_elements(convert_from(decode('${plans}','hex'),'UTF8')::jsonb)
        ORDER BY value->>'id'
      LOOP
        SELECT * INTO STRICT original FROM public.spells
          WHERE id = (entry->>'id')::uuid AND card_number = entry->>'card_number'
            AND deleted_at IS NULL AND concentration IS TRUE FOR UPDATE;
        digest := encode(sha256(convert_to(original.mechanics::jsonb::text, 'UTF8')), 'hex');
        IF digest = entry->>'after' THEN CONTINUE; END IF;
        IF digest IS DISTINCT FROM entry->>'before'
           OR original.support->>'status' IS DISTINCT FROM 'not_verified'
           OR coalesce(original.support->>'mechanics_locked','false') <> 'false' THEN
          RAISE EXCEPTION 'Scenario spell preimage or review state changed';
        END IF;
        patch := original.mechanics;
        FOR edit IN SELECT value FROM jsonb_array_elements(entry->'edits') LOOP
          patch := jsonb_set(patch, string_to_array(edit->>'path', ','), edit->'value', true);
        END LOOP;
        UPDATE public.spells SET mechanics = patch, updated_at = now() WHERE id = original.id
          RETURNING * INTO STRICT revised;
        IF encode(sha256(convert_to(revised.mechanics::jsonb::text, 'UTF8')), 'hex') IS DISTINCT FROM entry->>'after'
           OR revised.support IS DISTINCT FROM '{"status":"not_verified"}'::jsonb
           OR (to_jsonb(revised) - ARRAY['support','updated_at','mechanics']) IS DISTINCT FROM
              (to_jsonb(original) - ARRAY['support','updated_at','mechanics']) THEN
          RAISE EXCEPTION 'Unexpected scenario spell update';
        END IF;
        changed := changed + 1;
      END LOOP;
      PERFORM set_config('audit.spell_update_count', changed::text, true);
    END $repair$;
    SELECT current_setting('audit.spell_update_count');
    COMMIT;
  `);
  const updated = Number(result.trim());
  if (!/^\d+$/.test(result.trim()) || updated > rows.length) throw Error('Missing scenario repair result');
  return {patch:'spell-effects-v1', reviewed:rows.length, updated, unchanged:rows.length - updated};
}
