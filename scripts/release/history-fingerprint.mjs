// Preserve the existing complete, sorted row-hash multiset exactly.
// No cached baseline, skipped table, sampled row, or new digest protocol.
const id=value=>{if(!/^[a-z_][a-z0-9_]*$/.test(value))throw Error('Unsupported catalog identifier');return `"${value}"`;};
export function oldColumns(table,baselineIds){
 const added=[];
 if(table==='roguelike_runs'&&!baselineIds.includes('299_frozen_combat_catalogs'))added.push('combat_catalog_ref');
 if(['roguelike_command_receipts','character_runtime_commands'].includes(table)&&!baselineIds.includes('298_compact_command_receipts'))added.push('response_version','response_payload','response_sha256','response_length');
 if(['characters_v3','roguelike_runs'].includes(table)&&!baselineIds.includes('301_character_lifecycle'))added.push('deleted_at');
 if(!baselineIds.includes('307_catalog_presentation')){
  if(['actions','spells'].includes(table))added.push('is_narrative');
  if(table==='effects')added.push('is_technical');
 }
 return added;
}

// PostgreSQL jsonb sorts object keys by byte length, then unsigned bytes.
// For ASCII receipt columns we can emit the same object text without copying
// large nested jsonb values into a second jsonb document. Keep PostgreSQL's
// own scalar encoding and fall back to the whole record for other layouts.
function rowText(table,alias,columns){
 const original=`to_jsonb(${alias})::text`;
 if(!['roguelike_command_receipts','character_runtime_commands'].includes(table)
   ||!columns?.length||columns.length>48||columns.some(c=>!/^[a-z_][a-z0-9_]{0,62}$/.test(c)))return original;
 const ordered=[...columns].sort((a,b)=>a.length-b.length||(a<b?-1:a>b?1:0));
 const fields=ordered.flatMap((column,index)=>{
  const field=`${alias}.${id(column)}`,scalar=`to_jsonb(${field})::text`;
  const text=column==='request'||column==='response'
   ?`CASE WHEN pg_typeof(${field})='jsonb'::regtype THEN ${field}::text ELSE ${scalar} END`:scalar;
  return [`'${index?', ':'{'}"${column}": '`,`coalesce(${text},'null')`];
 });
 const text=`concat(${fields.join(',')},'}')`;
 if(alias!=='r')return text;
 // A writer snapshot may never lose a field if the catalog changed after
 // discovery. Verify the full list inside the hashing statement as well.
 const actual=`SELECT array_agg(attname::text ORDER BY attnum) FROM pg_catalog.pg_attribute WHERE attrelid='public.${id(table)}'::regclass AND attnum>0 AND NOT attisdropped`;
 return `CASE WHEN (${actual})=ARRAY[${columns.map(c=>`'${c}'`).join(',')}]::text[] THEN ${text} ELSE ${original} END`;
}

export function historyQuery(tables,baselineIds,{project=false,parallel=false}={}){
 const branches=tables.map(({name,columns})=>{
  const excluded=oldColumns(name,baselineIds);id(name);columns.forEach(id);
  const removed=excluded.length?`ARRAY[${excluded.map(x=>`'${x}'`).join(',')}]::text[]`:'ARRAY[]::text[]';
  const projected=columns.filter(c=>!excluded.includes(c));
  const source=project?`(SELECT ${projected.map(c=>`t.${id(c)}`).join(',')} FROM public.${id(name)} t) p`:`public.${id(name)} t`;
  const value=project?'to_jsonb(p)':`(to_jsonb(t)-${removed})`;
  if(parallel){
   const text=project?rowText(name,'p',projected):`${value}::text`;
   return `SELECT '${name}'::text AS name,encode(sha256(convert_to(${text},'UTF8')),'hex') AS h FROM ${source}`;
  }
  return `SELECT '${name}' AS name,count(*) AS rows,encode(sha256(convert_to(coalesce(string_agg(h,'' ORDER BY h),''),'UTF8')),'hex') AS content FROM (SELECT encode(sha256(convert_to(${value}::text,'UTF8')),'hex') h FROM ${source}) q`;
 });
 if(parallel)return aggregateRowHashes(tables.map(t=>t.name),branches);
 return `SELECT json_agg(q ORDER BY name) FROM (${branches.join(' UNION ALL ')}) q;`;
}

function aggregateRowHashes(names,branches,writer=false){
 const result=writer?'digest':'content',count=writer?'count(*)::int':'count(*)';
 return `WITH row_hashes AS MATERIALIZED (${branches.join(' UNION ALL ')}) SELECT json_agg(q ORDER BY name) FROM (SELECT names.name,coalesce(g.rows,0) AS rows,coalesce(g.content,encode(sha256(convert_to('','UTF8')),'hex')) AS ${result} FROM (VALUES ${names.map(name=>`('${name}')`).join(',')}) names(name) LEFT JOIN (SELECT name,${count} AS rows,encode(sha256(convert_to(string_agg(h,'' ORDER BY h),'UTF8')),'hex') AS content FROM row_hashes GROUP BY name) g USING(name)) q;`;
}

// Only a disposable rehearsal uses this complete scan. Keep the existing
// row bytes and sorted multiset, including empty tables and duplicate rows.
// Session-local planning settings permit two workers on the large relation;
// independent table aggregates otherwise leave that relation on one worker.
function parallelRead(query){
 return "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;SET LOCAL parallel_setup_cost=0;SET LOCAL parallel_tuple_cost=0;SET LOCAL min_parallel_table_scan_size=0;SET LOCAL max_parallel_workers_per_gather=2;SET LOCAL parallel_leader_participation=off;"+query+'ROLLBACK;';
}
export function parallelHistoryReadSQL(tables,baselineIds){
 return parallelRead(historyQuery(tables,baselineIds,{project:true,parallel:true}));
}

// Writer restore verifies the entire expanded database, including the ledger
// and all new fields. Never project these rows through the migration baseline.
export function parallelWriterHistoryReadSQL(names,columnsByTable=new Map()){
 if(!Array.isArray(names)||!names.length||new Set(names).size!==names.length)throw Error('Distinct writer tables required');
 const branches=names.map(name=>{
  if(typeof name!=='string'||name.length>63)throw Error('Unsupported catalog identifier');
  return `SELECT '${name}'::text AS name,encode(sha256(convert_to(${rowText(name,'r',columnsByTable.get(name))},'UTF8')),'hex') AS h FROM public.${id(name)} r`;
 });
 return parallelRead(aggregateRowHashes(names,branches,true));
}
