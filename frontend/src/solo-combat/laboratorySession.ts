import type {ForgeCharacter} from '../character/types';
import {runtimeInventoryPayload} from '../character/runtime';
import {writeDedicatedCombatTurnState} from './turnState';
import {readSoloCombatState, writeSoloCombatState} from './persistence';
import {controlledCharacterIds, type SoloCombatState} from './types';
import {laboratorySnapshots} from './laboratorySnapshots';
import type {SelectedAction} from './selectedAction';
import {performLaboratoryAction, type LaboratoryDice} from './laboratoryAction';

const key = (id: string) => `bagofholding:combat-lab:${id}`;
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

function readStored(id: string): string | null {
  try { return localStorage.getItem(key(id)); }
  catch { throw Error('Браузер не разрешил прочитать локальную сцену.'); }
}
export {readStored as readStoredLaboratoryScene};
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
export function hasLaboratorySession(id: string) { return readStored(id) !== null; }
export function readLaboratorySession(id: string) {
  const raw = readStored(id);
  return raw ? decode(id, parseScene(raw)) : null;
}
export function laboratoryCharacter(source: ForgeCharacter, rootId: string, fresh = false): ForgeCharacter {
  const session = fresh ? null : readLaboratorySession(rootId);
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
  const snapshot: Snapshot = {key: snapshotKey, map: state.battleMap?.name ?? 'Без карты',
    participants: state.initiative.length, round: state.world.scene.mode === 'encounter' ? state.world.scene.round : 1};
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
