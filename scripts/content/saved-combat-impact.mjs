import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {checkPostgres, localConfig} from '../start-local.mjs';
import {cleanEnvironment, execute, repositoryRoot, resolveTool} from '../testing/runtime.mjs';

// Only fields with the same representation on both sides. In particular,
// Card.Properties may be encoded as text in older databases. Art, text and
// update timestamps are deliberately not gameplay signals.
const compared = {
  spell: ['mechanics','level','school','ritual','concentration','component_verbal','component_somatic','component_material','is_narrative'],
  action: ['mechanics','is_narrative'],
  card: ['mechanics'],
  effect: ['mechanics','repeatable'],
  resource: ['resource_id','category','recharge'],
  class: ['hit_die','level_progression','resources','related_effects','related_actions','is_subclass','subclass_level','parent_class_id'],
  race: ['creature_type','speed','darkvision','level_progression','related_effects','related_actions','is_subrace','parent_race_id'],
  feat: ['category','ability_increase','related_effects','related_actions','repeatable'],
  background: ['ability_scores','origin_feat','skill_proficiencies','tool_proficiency'],
};

/** Match by owner and hash, just as the authoritative reader does. No names,
 * keys, IDs, player state, raw catalog rows or content hashes leave PostgreSQL.
 * The report indicates differences, never authorizes upgrading a saved frame. */
export function impactSQL() {
  const comparisons = Object.entries(compared).map(([kind, fields]) => {
    const projection = fields.map(field => `'${field}', c.${field}`).join(', ');
    const keys = fields.map(field => `'${field}'`).join(', ');
    return `SELECT e.run, '${kind}' AS kind,
        CASE WHEN NOT (e.entity->>'id' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') OR e.entity->>'id' IS NULL
          THEN 'invalid'
          WHEN c.id IS NULL THEN 'missing'
          WHEN EXISTS (SELECT FROM jsonb_each(jsonb_build_object(${projection})) v
            WHERE e.entity ? v.key AND e.entity->v.key IS DISTINCT FROM v.value) THEN 'changed'
          WHEN NOT (e.entity ?& array[${keys}]) THEN 'incomplete'
          ELSE 'same' END AS verdict
      FROM entries e LEFT JOIN public.${kind === 'class' ? 'classes' : kind + 's'} c ON c.id::text=e.entity->>'id' AND c.deleted_at IS NULL
      WHERE e.kind='${kind}'`;
  });
  return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
    SET LOCAL statement_timeout = '60s';
    WITH snapshots AS MATERIALIZED (
      SELECT r.id AS run, CASE WHEN r.combat_catalog_ref IS NULL THEN r.combat_catalog
        WHEN r.combat_catalog='{}'::jsonb AND f.artifact_hash=r.combat_envelope->>'artifactHash' THEN f.payload END AS catalog
      FROM public.roguelike_runs r
      LEFT JOIN public.frozen_combat_catalogs f ON f.content_hash=r.combat_catalog_ref AND f.user_id=r.user_id
      WHERE r.deleted_at IS NULL AND r.status='active' AND r.phase='combat' AND r.combat_envelope <> '{}'::jsonb
    ), supported AS MATERIALIZED (
      SELECT run,catalog->'entities' entities FROM snapshots
      WHERE catalog->>'schemaVersion'='1' AND jsonb_typeof(catalog->'entities')='object'
        AND NOT EXISTS (SELECT FROM jsonb_each(CASE WHEN jsonb_typeof(catalog->'entities')='object'
          THEN catalog->'entities' ELSE '{}' END) g WHERE jsonb_typeof(g.value)<>'array')
    ), entries AS MATERIALIZED (
      SELECT s.run,g.key AS kind,item.value AS entity FROM supported s
      CROSS JOIN LATERAL jsonb_each(s.entities) g CROSS JOIN LATERAL jsonb_array_elements(g.value) item
    ), results AS MATERIALIZED (
      ${comparisons.join('\nUNION ALL\n')}
    ), counts AS (
      SELECT kind,verdict,count(*) AS entries,count(distinct run) AS combats FROM results GROUP BY kind,verdict
    )
    SELECT json_build_object(
      'version',1,
      'saved',(SELECT count(*) FROM snapshots),
      'unsupported',(SELECT count(*) FROM snapshots)-(SELECT count(*) FROM supported),
      'different',(SELECT count(distinct run) FROM results WHERE verdict IN ('changed','missing')),
      'uncheckedEntries',(SELECT count(*) FROM entries)-(SELECT count(*) FROM results),
      'groups',coalesce((SELECT json_agg(counts ORDER BY kind,verdict) FROM counts),'[]'::json));
    ROLLBACK;`;
}

async function main() {
  if (process.argv.length !== 2 || !process.env.LOCALAPPDATA) throw Error('Use the managed Windows development stack');
  const home = path.join(process.env.LOCALAPPDATA, 'dnd-cards-dev');
  const state = JSON.parse(await readFile(path.join(repositoryRoot, 'outputs/local-dev/processes.json'), 'utf8'));
  const settings = JSON.parse((await readFile(state.file, 'utf8')).replace(/^\uFEFF/, ''));
  const config = localConfig(settings, state.database);
  if (!state.processes?.api || state.port !== config.pg.PGPORT) throw Error('Run the local stack first');
  const pgBin = process.env.TEST_PG_BIN;
  await checkPostgres(config, pgBin, path.join(home, 'postgres/data'), false);
  const raw = await execute(resolveTool('psql', pgBin && path.join(pgBin, 'psql.exe')),
    ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
      input: impactSQL(), timeout: 75000, env: cleanEnvironment({...config.pg, PGCLIENTENCODING:'UTF8'}),
    });
  const result = JSON.parse(raw);
  const folder = path.join(repositoryRoot, 'outputs', 'mechanics-audit');
  await mkdir(folder, {recursive:true});
  const directory = await mkdtemp(path.join(folder, 'impact-'));
  await writeFile(path.join(directory, 'saved-combats.json'), JSON.stringify(result, null, 2)+'\n', {flag:'wx'});
  console.log(JSON.stringify({directory, ...result}));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('Cannot compare saved combats. Check the managed local PostgreSQL instance and schema.'); process.exitCode = 1; });
}
