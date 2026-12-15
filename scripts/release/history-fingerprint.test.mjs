import {test} from 'node:test';
import assert from 'node:assert/strict';
import {oldColumns,historyQuery,parallelHistoryReadSQL,parallelWriterHistoryReadSQL} from './history-fingerprint.mjs';
test('writer rows are full records in a bounded read-only transaction, independent from migration projection',()=>{
 const names=['roguelike_command_receipts','roguelike_runs','actions','schema_migrations'];
 const sql=parallelWriterHistoryReadSQL(names);
 assert.match(sql,/^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;/);
 assert.match(sql,/SET LOCAL max_parallel_workers_per_gather=2;/);
 assert.match(sql,/ROLLBACK;$/);
 assert.equal(sql.match(/to_jsonb\(r\)::text/g)?.length,names.length);
 for(const name of names)assert.ok(sql.includes(`FROM public."${name}" r`));
 assert.match(sql,/count\(\*\)::int AS rows/);
 assert.match(sql,/string_agg\(h,'' ORDER BY h\)/);
 assert.match(sql,/ AS digest FROM \(VALUES /);
 assert.doesNotMatch(sql,/\bDISTINCT\b|\bLIMIT\b|\bWHERE\b/);
 const migration=parallelHistoryReadSQL([{name:'actions',columns:['id','is_narrative']}],[]);
 assert.match(migration,/SELECT t\."id" FROM public\."actions" t/);
 assert.match(migration,/ AS content FROM \(VALUES /);
});
test('writer table names must be distinct PostgreSQL identifiers',()=>{
 for(const names of [[],['foo','foo'],['x'.repeat(64)],['public.x'],["x'"],[''],[null]])assert.throws(()=>parallelWriterHistoryReadSQL(names));
});
test('receipt fields follow jsonb key order and retain all fields except declared migration projections',()=>{
 for(const name of ['roguelike_command_receipts','character_runtime_commands']){
  const columns=['response','aa','_z','response_version','request','id','b','a0'];
  const writer=parallelWriterHistoryReadSQL([name],new Map([[name,columns]]));
  const migration=parallelHistoryReadSQL([{name,columns}],[]);
  const keys=sql=>[...sql.matchAll(/"([a-z0-9_]+)": /g)].map(match=>match[1]);
  assert.deepEqual(keys(writer),['b','_z','a0','aa','id','request','response','response_version']);
  assert.deepEqual(keys(migration),keys(writer).slice(0,-1));
  assert.deepEqual(keys(parallelHistoryReadSQL([{name,columns}],['298_compact_command_receipts'])),keys(writer));
  assert.match(writer,/pg_catalog\.pg_attribute/);
  assert.match(writer,/ELSE to_jsonb\(r\)::text END/);
  assert.match(migration,/pg_typeof\(p\."response"\)='jsonb'::regtype/);
  assert.doesNotMatch(historyQuery([{name,columns}],[],{project:true}),/concat\(/);
 }
});
test('wide, empty, unsupported and non-receipt layouts keep the previous full-record encoding',()=>{
 const name='character_runtime_commands',many=Array.from({length:49},(_,i)=>'col'+i);
 const writer=columns=>parallelWriterHistoryReadSQL([name],new Map([[name,columns]]));
 for(const columns of [[],many,['hyphen-name'],['x'.repeat(64)]]){
  assert.doesNotMatch(writer(columns),/concat\(/);
  assert.match(writer(columns),/to_jsonb\(r\)::text/);
 }
 assert.match(writer(many.slice(0,48)),/concat\(/);
 for(const columns of [[],many,['response_version']])assert.match(parallelHistoryReadSQL([{name,columns}],[]),/to_jsonb\(p\)::text/);
 assert.doesNotMatch(parallelHistoryReadSQL([{name:'actions',columns:['response']}],[]),/concat\(/);
});
test('presentation compares every preexisting catalog column and retains flags after baseline installation',()=>{
 for(const [name,flag] of [['actions','is_narrative'],['spells','is_narrative'],['effects','is_technical']]) {
  assert.deepEqual(oldColumns(name,[]),[flag]);
  assert.deepEqual(oldColumns(name,['307_catalog_presentation']),[]);
  const before=historyQuery([{name,columns:['id','mechanics','support',flag]}],[],{project:true});
  assert.match(before,/t\."mechanics",t\."support"/);assert.ok(!before.includes(`t."${flag}"`));
  const after=historyQuery([{name,columns:['id','mechanics','support',flag]}],['307_catalog_presentation'],{project:true});assert.ok(after.includes(`t."${flag}"`));
 }
});
test('lifecycle expansion compares all original character and run columns before its nullable column existed',()=>{
 assert.deepEqual(oldColumns('characters_v3',[]),['deleted_at']);
 assert.deepEqual(oldColumns('roguelike_runs',[]),['combat_catalog_ref','deleted_at']);
 assert.deepEqual(oldColumns('roguelike_runs',['299_frozen_combat_catalogs','301_character_lifecycle']),[]);
 assert.deepEqual(oldColumns('characters_v3',['301_character_lifecycle']),[]);
 const sql=historyQuery([{name:'characters_v3',columns:['id','name','deleted_at']}],[],{project:true});
 assert.match(sql,/SELECT t\."id",t\."name"/);assert.doesNotMatch(sql,/SELECT[^;]*t\."deleted_at"/);
 const accepted=historyQuery([{name:'characters_v3',columns:['id','name','deleted_at']}],['301_character_lifecycle'],{project:true});
 assert.match(accepted,/t\."deleted_at"/);
});
