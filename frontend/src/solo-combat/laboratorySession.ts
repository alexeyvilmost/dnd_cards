import type {ForgeCharacter} from '../character/types';
import {runtimeInventoryPayload} from '../character/runtime';
import {writeDedicatedCombatTurnState} from './turnState';
import {readSoloCombatState, writeSoloCombatState} from './persistence';
import {controlledCharacterIds,SOLO_COMBAT_KEY, type SoloCombatState} from './types';
import {laboratorySnapshots} from './laboratorySnapshots';
import type {SelectedAction} from './selectedAction';
import {performLaboratoryAction, type LaboratoryDice} from './laboratoryAction';

import { laboratoryKey as key, readStoredLaboratoryScene as readStored } from './laboratoryStorage';
export { hasLaboratorySession, readStoredLaboratoryScene } from './laboratoryStorage';
interface Snapshot { key: string; map: string; participants: number; round: number }
interface LastAction {key: string; name: string}
export interface LaboratoryHistory {start?: Snapshot; previous?: Snapshot; action?: LastAction}
export interface LaboratoryRecording {before: SoloCombatState; command: SelectedAction}
const changed = 'Сцена изменилась в другой вкладке. Откройте её заново.';
interface StoredScene {
  version: 1;
  turnState: Record<string, unknown>;
  characters: Record<string, ForgeCharacter>;
  history?: LaboratoryHistory;
}
interface StoredAction {scene: StoredScene; command: SelectedAction}

function writeStored(id: string, scene: StoredScene) {
  try { localStorage.setItem(key(id), JSON.stringify(scene)); }
  catch { throw Error('Не удалось записать сцену. Проверьте свободное место и доступ к хранилищу браузера.'); }
}
function parseScene(raw: string): StoredScene {
  try {
    const saved: StoredScene = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') throw Error();
    const action = saved.history?.action;
    if (action && (typeof action.key !== 'string' || typeof action.name !== 'string')) throw Error();
    for (const point of [saved.history?.start, saved.history?.previous]) {
      if (point && (typeof point.key !== 'string' || typeof point.map !== 'string'
        || !Number.isSafeInteger(point.round) || !Number.isSafeInteger(point.participants))) throw Error();
    }
    return saved;
  }
  catch { throw Error('Сохранённая сцена повреждена.'); }
}
function parseAction(raw: string): StoredAction {
  try {
    const saved: StoredAction = JSON.parse(raw);
    if (!saved?.scene || !saved.command?.intent) throw Error();
    return saved;
  } catch { throw Error('Копия действия повреждена.'); }
}
function decode(id: string, saved: StoredScene) {
  if(saved.version !== 1 || !saved.characters?.[id]) throw Error('Сохранённая тестовая сцена несовместима. Создайте новую сцену.');
  const state = readSoloCombatState(saved.turnState, id, saved.characters[id].runtime_revision ?? 0);
  if(!state) throw Error('Не удалось прочитать тестовую сцену. Создайте новую сцену.');
  return {state, characters: saved.characters};
}
export function readLaboratorySession(id: string) {
  const raw = readStored(id);
  return raw ? decode(id, parseScene(raw)) : null;
}
export function laboratoryCharacter(source: ForgeCharacter, rootId: string, fresh = false): ForgeCharacter {
  const session = fresh ? null : readLaboratorySession(rootId);
  const saved=session?.characters[source.id];
  if(session && (source.access_mode==='legacy_public_readonly' || session.characters[rootId].user_id!==source.user_id ||
    (saved && (saved.id!==source.id || saved.user_id!==source.user_id)))) throw Error(wrongOwner);
  const row = structuredClone(session?.characters[source.id] ?? source);
  row.current_encounter_id = null;
  row.turn_state = writeSoloCombatState(row.turn_state, source.id === rootId ? session?.state ?? null : null);
  return row;
}
function sceneFromState(state: SoloCombatState, characters: Record<string, ForgeCharacter>): StoredScene {
  const rows = {...characters};
  for (const actorId of controlledCharacterIds(state)) {
    const row = rows[actorId], actor = state.world.actors[actorId];
    if(!row || !actor) throw Error('Лист участника тестовой сцены не загружен');
    rows[actorId] = {...row, current_hp: actor.runtime.hp.current, max_hp: actor.runtime.hp.max,
      resources: actor.runtime.resources, max_resources: actor.runtime.maxResources,
      active_effects: actor.runtime.activeEffects, inventory_items: runtimeInventoryPayload(actor.runtime),
      equipment: actor.runtime.equipment,
      turn_state: writeDedicatedCombatTurnState(row.turn_state, actor.runtime, state, {actorId, includeSnapshot: false})};
  }
  return {version: 1, turnState: writeSoloCombatState(null,state), characters: rows};
}

export function saveLaboratorySession(id: string, state: SoloCombatState, characters: Record<string, ForgeCharacter>, fresh = false, action?: LastAction | null) {
  const scene = sceneFromState(state, characters);
  const history = laboratoryHistory(id, fresh);
  const updated = action === undefined ? history : {...history, action: action ?? undefined};
  writeStored(id, {...scene, history: fresh ? undefined : updated});
  if (fresh) forgetSnapshots(history);
  else if (action !== undefined) forgetSnapshots({action:history.action});
  return scene.characters;
}

export async function saveLaboratoryAction(id: string, next: SoloCombatState, characters: Record<string, ForgeCharacter>,
  {before, command}: LaboratoryRecording, active: () => boolean, warn: (message: string) => void) {
  const raw = readStored(id);
  if (!raw) throw Error(changed);
  const current = decode(id, parseScene(raw));
  if (current.state.world.id !== before.world.id || current.state.world.revision !== before.world.revision
    || current.state.boardRevision !== before.boardRevision || current.characters[id].user_id !== characters[id].user_id) throw Error(changed);
  const actionId = command.intent.type === 'familiar_touch' ? command.intent.spellActionId : command.intent.actionId;
  const name = before.catalogActions.find(a => a.id === actionId)?.name ?? 'Действие героя';
  const recording: StoredAction = {scene:sceneFromState(before, characters), command};
  const key = await laboratorySnapshots.add(JSON.stringify(recording)).catch(() => null);
  const action = key ? {key, name} : null;
  try {
    if (!active() || readStored(id) !== raw) throw Error(changed);
    const rows = saveLaboratorySession(id, next, characters, false, action);
    if (!action) warn('Действие выполнено. Для повтора нужен доступ к хранилищу браузера.');
    return rows;
  } catch (reason) {
    if (action) forgetSnapshots({action});
    throw reason;
  }
}

export function laboratoryHistory(id: string, replacing = false): LaboratoryHistory {
  const raw = readStored(id);
  try { return raw ? parseScene(raw).history ?? {} : {}; }
  catch (error) {
    if (replacing) return {};
    throw error;
  }
}

function forgetSnapshots(history: LaboratoryHistory) {
  for (const snapshot of [history.start, history.previous, history.action]) {
    // Cleanup is best effort, after the new local pointers have committed.
    if (snapshot) void laboratorySnapshots.remove(snapshot.key).catch(() => undefined);
  }
}

export function clearLaboratorySession(id: string) {
  const history = laboratoryHistory(id, true);
  localStorage.removeItem(key(id));
  forgetSnapshots(history);
}

export type LaboratoryOperation = 'remember' | 'start' | 'previous' | 'action';

function describeSnapshot(key:string,state:SoloCombatState):Snapshot {
  return {key,map:state.battleMap?.name??'Без карты',participants:state.initiative.length,
    round:state.world.scene.mode==='encounter'?state.world.scene.round:1};
}

/** Publish a new pointer only after its complete copy is durable. An aborted
 * write or a concurrent change leaves both existing pointers untouched. */
export async function changeLaboratoryScene(id: string, operation: LaboratoryOperation, expected: LaboratoryHistory = {}, active = () => true, dice: LaboratoryDice = {}) {
  const raw = readStored(id);
  if (!raw) throw Error('Откройте сохранённую сцену и повторите попытку.');
  const current = parseScene(raw);
  const history = current.history ?? {};
  if (history.start?.key !== expected.start?.key || history.previous?.key !== expected.previous?.key
    || history.action?.key !== expected.action?.key) throw Error(changed);
  const {state} = decode(id, current);
  let next = current;
  if (operation !== 'remember') {
    const snapshot = history[operation];
    if (!snapshot) throw Error('Сначала сохраните начало боя.');
    const copy = await laboratorySnapshots.get(snapshot.key).catch(() => {
      throw Error('Браузер не разрешил прочитать копию сцены.');
    });
    if (!copy) throw Error('Копия сцены не найдена в этом браузере.');
    const recording = operation === 'action' ? parseAction(copy) : null;
    next = recording?.scene ?? parseScene(copy);
    const restored = decode(id, next);
    if (restored.characters[id].user_id !== current.characters[id].user_id
      || controlledCharacterIds(restored.state).some(actorId => restored.characters[actorId]?.id !== actorId || !restored.state.world.actors[actorId])) {
      throw Error('Не удалось подтвердить состав участников. Текущая сцена сохранена.');
    }
    if (recording) {
      if (restored.state.world.id !== state.world.id) throw Error(changed);
      next = sceneFromState(performLaboratoryAction(restored.state, recording.command, dice), restored.characters);
    }
  }
  const slot = operation === 'remember' ? 'start' : 'previous';
  const snapshotKey = await laboratorySnapshots.add(raw).catch(() => {
    throw Error('Не удалось сохранить копию. Проверьте свободное место и доступ к хранилищу браузера.');
  });
  const snapshot=describeSnapshot(snapshotKey,state);
  const updated = {...history, [slot]: snapshot};
  const discardAction = operation === 'start' || operation === 'previous';
  if (discardAction) delete updated.action;
  try {
    if (!active() || readStored(id) !== raw) throw Error(changed);
    writeStored(id, {...next, history: updated});
  } catch (reason) {
    forgetSnapshots({[slot]: snapshot});
    throw reason;
  }
  forgetSnapshots({[slot]: history[slot]});
  if (discardAction) forgetSnapshots({action:history.action});
  return updated;
}

type PortableScene = Omit<StoredScene,'history'>;
interface LaboratoryCopy {
  version:1;
  scene:PortableScene;
  snapshots:{start?:PortableScene;previous?:PortableScene;action?:{scene:PortableScene;command:SelectedAction}};
}
const incompatible='Копия лаборатории повреждена или несовместима. Текущая сцена сохранена.';
const wrongOwner='Проверьте, что все персонажи копии доступны в вашем аккаунте.';
const isRecord=(value:unknown):value is Record<string,unknown>=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
const privateKeys=new Set(['token','authtoken','accesstoken','refreshtoken','invitetoken','password','passwordhash',
  'secret','clientsecret','apikey','authorization','cookie','sessionid','email']);

/** Only durable game data leaves the browser. Account, contact and free-form
 * profile fields aren't needed to replay a fight. Keep game tokens and the
 * temporary laboratoryBuild used to undo a test level change. */
function gameData<T>(value:T):T {
  if (value===undefined) throw Error(incompatible);
  return JSON.parse(JSON.stringify(value,(field,item)=>{
    if (['__proto__','prototype','constructor'].includes(field)) throw Error(incompatible);
    return privateKeys.has(field.replace(/[_-]/g,'').toLowerCase()) ? undefined : item;
  })) as T;
}

function portableScene(id:string,owner:string,value:unknown,importing:boolean):PortableScene {
  if (!owner || !isRecord(value) || value.version!==1 || !isRecord(value.turnState) || !isRecord(value.characters)
    || (importing && Object.keys(value).some(k=>!['version','turnState','characters'].includes(k)))) throw Error(incompatible);
  if (importing && Object.keys(value.turnState).some(field=>field!==SOLO_COMBAT_KEY)) throw Error(incompatible);
  const scene=value as unknown as StoredScene;
  const {state}=decode(id,scene);
  const ids=controlledCharacterIds(state);
  if (!ids.includes(id) || (importing && Object.keys(scene.characters).length!==ids.length)) throw Error(wrongOwner);
  if (!['active','victory','defeat'].includes(state.outcome) || !Array.isArray(state.playerActionIds)
    || !Array.isArray(state.certifiedPlayerActionIds) || state.world.scene.mode!=='encounter') throw Error(incompatible);
  const order=state.world.scene.initiative;
  if (!order.length || new Set(order).size!==order.length || state.initiative.length!==order.length
    || state.initiative.some((entry,i)=>entry.actorId!==order[i] || !Number.isFinite(entry.total))
    || order.some(actorId=>!state.world.actors[actorId])) throw Error(incompatible);
  for(const [actorId,token] of Object.entries(state.tokens)) {
    if(!state.world.actors[actorId] || token.actorId!==actorId
      || !Number.isSafeInteger(token.position?.x) || !Number.isSafeInteger(token.position?.y)) throw Error(incompatible);
  }
  const characters:Record<string,ForgeCharacter>={};
  for(const actorId of ids) {
    const row=scene.characters[actorId];
    if(!row || row.id!==actorId || row.user_id!==owner || row.access_mode!=='owner'
      || row.character_type==='dungeon_crawl' || !state.world.actors[actorId] || !state.tokens[actorId]) throw Error(wrongOwner);
    // Explicit field list prevents accidental upload of future private
    // associations or account metadata appended to a character response.
    const fields=[
      'id','user_id','access_mode','name','avatar_url','system_id','ruleset_version','character_type',
      'character_schema_version','race_id','lineage_id','class_id','class_levels','subclass_ids',
      'background_id','level','feat_ids','spell_ids','action_ids','effect_ids','resource_ids','abilities',
      'skill_proficiencies','skill_expertise','saving_throw_proficiencies','tool_proficiencies','tool_expertise',
      'languages','resolved_choices','rule_state','max_hp','current_hp','speed','proficiency_bonus','armor_class',
      'initiative_bonus','passive_perception','equipment','inventory_items','resources','max_resources',
      'active_effects','turn_state','currency','runtime_revision','created_at','updated_at','laboratoryBuild',
    ] as const satisfies readonly (keyof ForgeCharacter | 'laboratoryBuild')[];
    const playable=Object.fromEntries(fields.filter(field=>Object.hasOwn(row,field)).map(field=>[field,Reflect.get(row,field)]));
    characters[actorId]={...playable,current_encounter_id:null} as ForgeCharacter;
  }
  return {version:1,characters,turnState:{[SOLO_COMBAT_KEY]:scene.turnState[SOLO_COMBAT_KEY]}};
}

function actionName(id:string,scene:PortableScene,command:SelectedAction):string {
  const {state}=decode(id,scene);
  const intent=command?.intent;
  if(!intent || !controlledCharacterIds(state).includes(intent.actorId)
    || !['action','approach_action','familiar_touch'].includes(intent.type)
    || (command.scenarioObjects!==undefined && !Array.isArray(command.scenarioObjects))) throw Error(incompatible);
  const targets=intent.type==='action'?intent.targetIds:[intent.targetActorId];
  if(!Array.isArray(targets) || targets.some(target=>typeof target!=='string'||!Object.hasOwn(state.world.actors,target))) throw Error(incompatible);
  if(intent.type==='familiar_touch'&&state.world.actors[intent.familiarActorId]?.familiarState?.ownerActorId!==intent.actorId) throw Error(incompatible);
  const actionId=intent.type==='familiar_touch'?intent.spellActionId:intent.actionId;
  const action=state.catalogActions.find(row=>row.id===actionId);
  if (!action || typeof action.name!=='string') throw Error(incompatible);
  return action.name;
}

export async function readLaboratoryCopy(id:string,owner:string):Promise<LaboratoryCopy> {
  const original=readStored(id);
  if(!original)throw Error('Сначала создайте сцену в этом браузере.');
  const saved=parseScene(original);
  const scene=portableScene(id,owner,saved,false);
  const snapshots:LaboratoryCopy['snapshots']={};
  for(const slot of ['start','previous','action'] as const) {
    const point=saved.history?.[slot];
    if(!point)continue;
    const raw=await laboratorySnapshots.get(point.key).catch(()=>undefined);
    if(!raw)throw Error('Не удалось прочитать все попытки в этом браузере. Копия в аккаунте сохранена без изменений.');
    if(slot==='action') {
      const recording=parseAction(raw);
      const before=portableScene(id,owner,recording.scene,false);
      actionName(id,before,recording.command);
      snapshots.action={scene:before,command:recording.command};
    } else snapshots[slot]=portableScene(id,owner,parseScene(raw),false);
  }
  if(readStored(id)!==original)throw Error(changed);
  return gameData({version:1,scene,snapshots});
}

/** Stage all new IDB rows before publishing the localStorage pointer. A
 * foreign document must never supply a browser key for reading or deletion. */
export async function restoreLaboratoryCopy(id:string,owner:string,document:unknown,
  ownedIds:()=>Promise<ReadonlySet<string>>,active=()=>true) {
  const original=readStored(id);
  if(original && parseScene(original).characters?.[id]?.user_id!==owner)throw Error(wrongOwner);
  const old=laboratoryHistory(id);
  const history:LaboratoryHistory={};
  try {
    if(!isRecord(document) || document.version!==1 || !isRecord(document.snapshots) || Object.keys(document).length!==3
      || Object.keys(document.snapshots).some(k=>!['start','previous','action'].includes(k)))throw Error(incompatible);
    const raw=gameData(document.scene),snapshots=gameData(document.snapshots);
    const scene=portableScene(id,owner,raw,true);
    const participants=new Set(Object.keys(scene.characters));
    const points:LaboratoryCopy['snapshots']={};
    for(const slot of ['start','previous','action'] as const) {
      const value=snapshots[slot];
      if(value===undefined)continue;
      if(!isRecord(value))throw Error(incompatible);
      const next=portableScene(id,owner,slot==='action'?value.scene:value,true);
      for(const actor of Object.keys(next.characters))participants.add(actor);
      if(slot==='action') {
        if(!isRecord(value.command) || Object.keys(value).length!==2
          || Object.keys(value.command).some(key=>key!=='intent'&&key!=='scenarioObjects')
          || decode(id,next).state.world.id!==decode(id,scene).state.world.id)throw Error(incompatible);
        const command=value.command as unknown as SelectedAction;
        actionName(id,next,command);
        points.action={scene:next,command};
      } else points[slot]=next;
    }
    const owned=await ownedIds();
    for(const actor of participants)if(!owned.has(actor))throw Error(wrongOwner);
    for(const slot of ['start','previous','action'] as const) {
      if(!active() || readStored(id)!==original)throw Error(changed);
      const point=points[slot];
      if(!point)continue;
      const snapshotKey=await laboratorySnapshots.add(JSON.stringify(point)).catch(()=>{
        throw Error('Не удалось сохранить попытки. Проверьте свободное место и доступ к хранилищу браузера.');
      });
      if('command' in point) {
        history.action={key:snapshotKey,name:actionName(id,point.scene,point.command)};
      } else if(slot!=='action') {
        history[slot]=describeSnapshot(snapshotKey,decode(id,point).state);
      }
    }
    if(!active() || readStored(id)!==original)throw Error(changed);
    writeStored(id,{...scene,history});
  } catch(reason) {
    forgetSnapshots(history);
    throw reason;
  }
  forgetSnapshots(old);
}
