import { encountersApi, isEncounterCreationId, type EncounterApply, type ApplyOp } from '../battle/encountersApi';
import { ApiRequestError } from '../api/client';
import { newRequestId } from '../api/requestId';
import { canonicalStringify, sha256String } from '../rules-core/determinism';
import { readSoloCombatState } from '../solo-combat/persistence';
import { writeDedicatedCombatTurnState } from '../solo-combat/turnState';
import { charactersV3Api, type PatchCharacterRuntimeRequest } from './api';
import type { ForgeCharacter } from './types';
import { readDeathSaves } from './death';
import { activeRunId, notifyRunUpdated } from '../roguelike/navigation';

const owns = (value: object, key: PropertyKey): boolean => Object.prototype.hasOwnProperty.call(value, key);

function encounterOwnedPatch(character: ForgeCharacter, payload: PatchCharacterRuntimeRequest): Record<string, unknown> | null {
  const set: Record<string, unknown> = {};
  if (payload.current_hp !== undefined && payload.current_hp !== character.current_hp) set.hp = payload.current_hp;
  if (payload.active_effects !== undefined && canonicalStringify(payload.active_effects ?? []) !== canonicalStringify(character.active_effects ?? [])) {
    set.activeEffects = payload.active_effects ?? [];
  }
  if (payload.turn_state && owns(payload.turn_state, 'temp_hp')) {
    const temp = Number(payload.turn_state.temp_hp);
    if (Number.isFinite(temp) && temp !== Number(character.turn_state?.temp_hp ?? 0)) set.temp = temp;
  }
  // A cast or dismissal may only alter a companion, leaving the hero's own
  // HP and effects unchanged. Use the same versioned board+sheet commit.
  if (!Object.keys(set).length && payload.turn_state) {
    const changed = [character.turn_state, payload.turn_state].some(turn => {
      const envelope = turn?.canonical_rules_world_v1 as {world?:{actors?:Record<string,{kind?:string}>}}|undefined;
      return Object.values(envelope?.world?.actors ?? {}).some(actor => actor?.kind === 'summonedActor');
    });
    if (changed && canonicalStringify(character.turn_state?.canonical_rules_world_v1 ?? null)
      !== canonicalStringify(payload.turn_state.canonical_rules_world_v1 ?? null)) set.hp = character.current_hp;
  }
  return Object.keys(set).length ? set : null;
}

function soloCombatOwnedPatch(
  character: ForgeCharacter,
  payload: PatchCharacterRuntimeRequest,
): PatchCharacterRuntimeRequest {
  const revision = Number(character.runtime_revision);
  if (!Number.isSafeInteger(revision) || revision < 0) return payload;
  const combat = readSoloCombatState(character.turn_state, character.id, revision);
  if (!combat || combat.outcome !== 'active') return payload;
  const actor = combat.world.actors[character.id];
  if (!actor) throw new Error('Активный одиночный бой не содержит владельца листа');

  const runtime = structuredClone(actor.runtime);
  if (owns(payload, 'current_hp') && payload.current_hp !== undefined) {
    runtime.hp.current = payload.current_hp;
  }
  if (owns(payload, 'max_hp') && payload.max_hp !== undefined) {
    runtime.hp.max = payload.max_hp;
  }
  if (payload.resources !== undefined) runtime.resources = structuredClone(payload.resources);
  if (payload.max_resources !== undefined) runtime.maxResources = structuredClone(payload.max_resources);
  if (payload.active_effects !== undefined) {
    runtime.activeEffects = structuredClone(payload.active_effects) as typeof runtime.activeEffects;
  }
  if (payload.turn_state && owns(payload.turn_state, 'temp_hp')) {
    const temp = Number(payload.turn_state.temp_hp);
    if (Number.isFinite(temp)) runtime.hp.temp = Math.max(0, temp);
  }
  if (payload.turn_state && owns(payload.turn_state, 'death_saves')) {
    runtime.deathSaves = readDeathSaves(payload.turn_state);
  }

  const nextRevision = revision + 1;
  const nextCombat = {
    ...combat,
    runtimeRevision: nextRevision,
    participantRuntimeRevisions: {
      ...(combat.participantRuntimeRevisions ?? {}),
      [character.id]: nextRevision,
    },
    world: {
      ...combat.world,
      actors: {
        ...combat.world.actors,
        [character.id]: { ...actor, runtime },
      },
    },
  };
  return {
    ...payload,
    expected_runtime_revision: payload.expected_runtime_revision ?? revision,
    turn_state: writeDedicatedCombatTurnState(
      payload.turn_state ?? character.turn_state,
      runtime,
      nextCombat,
    ),
  };
}

// Keep only the id and version of an unconfirmed operation, scoped to this
// tab and user. A deliberate repeat of the same edit must address its receipt
// even if the actor has already changed. No sheet data is stored or resent on
// mount. With storage disabled the two server preconditions still protect it.
type PendingEdit = { hash: string; command_id: string; seq: number; actorId: string };
function readEdit(key: string): PendingEdit | undefined {
  try {
    const edit = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (edit && isEncounterCreationId(edit.command_id) && Number.isSafeInteger(edit.seq) && edit.seq >= 0
      && typeof edit.actorId === 'string') return edit;
  } catch { /* Optional tab storage. */ }
}

async function persistEncounterEdit(
  character: ForgeCharacter, encounterID: string, payload: PatchCharacterRuntimeRequest,
  set: Record<string, unknown>, apply?: EncounterApply,
): Promise<ForgeCharacter> {
  const revision = payload.expected_runtime_revision ?? character.runtime_revision;
  if (revision === undefined || !Number.isSafeInteger(revision) || revision < 0 || revision !== character.runtime_revision) {
    throw new Error('Обновите лист, чтобы получить текущую версию персонажа.');
  }
  const patch = { ...payload, expected_runtime_revision: revision };
  delete patch.current_hp;
  delete patch.active_effects;
  if (patch.turn_state) {
    patch.turn_state = { ...patch.turn_state };
    delete patch.turn_state.temp_hp;
    // A temp-only patch must not clear other keys on the sheet.
    if (!Object.keys(patch.turn_state).length) delete patch.turn_state;
  }
  const sheet = { character_id: character.id, patch };
  const key = 'encounter:edit:v1:' + sha256String(canonicalStringify([character.user_id ?? '', encounterID, character.id]));
  const hash = sha256String(canonicalStringify({ set, sheet }));
  let edit = readEdit(key);
  if (edit?.hash !== hash) {
    const encounter = await encountersApi.get(encounterID);
    const actor = encounter.state.combatants.find(c => c.characterId === character.id);
    if (!actor || (owns(set, 'hp') && actor.hp !== character.current_hp)
      || (owns(set, 'temp') && (actor.temp ?? 0) !== Number(character.turn_state?.temp_hp ?? 0))
      || (owns(set, 'activeEffects') && canonicalStringify(actor.activeEffects ?? []) !== canonicalStringify(character.active_effects ?? []))) {
      throw new Error('Состояние персонажа в бою изменилось. Обновите лист перед повтором.');
    }
    edit = { hash, seq: encounter.seq, actorId: actor.actorId, command_id: newRequestId() };
    try { sessionStorage.setItem(key, JSON.stringify(edit)); } catch { /* Optional tab storage. */ }
  }
  const command: ApplyOp = { command_id: edit.command_id, sheet, patches: [{ actor_id: edit.actorId, set }] };
  const clear = () => {
    try { if (readEdit(key)?.command_id === command.command_id) sessionStorage.removeItem(key); } catch { /* Optional. */ }
  };
  try {
    const result = await (apply ? apply(command, edit.seq) : encountersApi.apply(encounterID, edit.seq, command));
    const updated = result.character;
    if (!updated || updated.id !== character.id || updated.user_id !== character.user_id || updated.current_encounter_id !== encounterID
      || updated.access_mode !== 'owner' || !Number.isSafeInteger(updated.runtime_revision)
      || (result.replayed ? (updated.runtime_revision ?? 0) <= revision : updated.runtime_revision !== revision + 1)) {
      throw new ApiRequestError('Сервер не подтвердил изменение листа в бою.');
    }
    clear();
    return updated;
  } catch (reason) {
    if (reason instanceof ApiRequestError && reason.status && reason.status >= 400 && reason.status < 500 && ![408, 425, 429].includes(reason.status)) clear();
    throw reason;
  }
}

/** The board and the sheet must commit together when both change. Ordinary
 * expenses, solo and camp flows retain their own PATCH contracts. */
export async function persistCharacterRuntime(
  character: ForgeCharacter,
  payload: PatchCharacterRuntimeRequest,
  applyEncounter?: EncounterApply,
  sheetAction = false,
): Promise<ForgeCharacter> {
  const effectivePayload = character.current_encounter_id
    ? payload
    : soloCombatOwnedPatch(character, payload);
  // The sheet often sends its whole runtime, even for an unrelated expense.
  // Capture the board version before spending anything, and submit only the
  // fields this edit actually changes. Never stamp old HP onto a newer GET.
  const encounterID = character.current_encounter_id;
  const set = encounterID ? encounterOwnedPatch(character, effectivePayload) : null;
  if (encounterID && set) return persistEncounterEdit(character, encounterID, effectivePayload, set, applyEncounter);
  const runId = sheetAction && character.character_type === 'dungeon_crawl' ? activeRunId() : undefined;
  const updated = runId
    ? await charactersV3Api.patchRuntime(character.id,
      { ...effectivePayload, expected_runtime_revision: character.runtime_revision ?? undefined },
      { runId, intent: 'camp_action' })
    : await charactersV3Api.patchRuntime(character.id, effectivePayload);
  if (runId) notifyRunUpdated();
  return updated;
}
