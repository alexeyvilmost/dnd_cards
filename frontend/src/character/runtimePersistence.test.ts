// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../api/client';
import { encountersApi, type EncounterApply } from '../battle/encountersApi';
import { charactersV3Api } from './api';
import { persistCharacterRuntime } from './runtimePersistence';
import type { ForgeCharacter } from './types';
import { createWorld, type ActorState, type RulesetReference } from '../rules-core/domain';
import type { RuntimeState } from '../mvp/contracts';
import { readSoloCombatState, writeSoloCombatState } from '../solo-combat/persistence';
import { SOLO_COMBAT_SCHEMA_VERSION, type SoloCombatState } from '../solo-combat/types';

const character = (linked = true): ForgeCharacter => ({
  id: 'character-1',
  name: 'Hero',
  access_mode: 'owner',
  user_id: 'player',
  runtime_revision: 10,
  current_hp: 10,
  max_hp: 10,
  active_effects: [{ id: 'old', name: 'Old' }],
  turn_state: { temp_hp: 2, death_saves: { failures: 0 } },
  current_encounter_id: linked ? 'encounter-1' : null,
} as unknown as ForgeCharacter);

afterEach(() => { sessionStorage.clear(); vi.restoreAllMocks(); });

describe('persistCharacterRuntime encounter ownership', () => {
  it('sends a companion-only cast or dismissal through the same revisioned command',async()=>{
    const hero=character();
    const state={combatants:[{actorId:'hero',characterId:hero.id,hp:10,maxHp:10,name:hero.name}],round:1,activeIndex:0};
    const room={id:'encounter-1',name:'Fight',owner_user_id:'gm',seq:7,state};
    const get=vi.spyOn(encountersApi,'get').mockResolvedValue(room);
    const patch=vi.spyOn(charactersV3Api,'patchRuntime');
    const turn_state={canonical_rules_world_v1:{world:{actors:{spirit:{kind:'summonedActor'}}}}};
    const after={...hero,turn_state,runtime_revision:11};
    const apply=vi.fn<EncounterApply>().mockResolvedValue({seq:8,committed_seq:8,state,character:after});
    await persistCharacterRuntime(hero,{turn_state},apply);
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({
      patches:[{actor_id:'hero',set:{hp:10}}],
      sheet:{character_id:hero.id,patch:{expected_runtime_revision:10,turn_state}},
    }),7);
    const reset={...turn_state,canonical_rules_world_v1:{world:{actors:{}}}};
    get.mockResolvedValue({...room,seq:8});
    apply.mockResolvedValue({seq:9,committed_seq:9,state,character:{...hero,runtime_revision:12}});
    await persistCharacterRuntime(after,{turn_state:reset},apply);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(patch).not.toHaveBeenCalled();
  });
  it('uses only CharacterV3 PATCH when no encounter owns the runtime', async () => {
    const unlinked = character(false);
    const patch = vi.spyOn(charactersV3Api, 'patchRuntime').mockResolvedValue({ ...unlinked, current_hp: 7 });
    const getEncounter = vi.spyOn(encountersApi, 'get');

    await expect(persistCharacterRuntime(unlinked, { current_hp: 7 })).resolves.toMatchObject({ current_hp: 7 });
    expect(patch).toHaveBeenCalledWith('character-1', { current_hp: 7 });
    expect(getEncounter).not.toHaveBeenCalled();
  });

  it('sends protected fields and costs together and never sends the compatibility PATCH first', async () => {
    const linked = character(true);
    const patch = vi.spyOn(charactersV3Api, 'patchRuntime');
    vi.spyOn(encountersApi, 'get').mockResolvedValue({
      id: 'encounter-1', name: 'Fight', owner_user_id: 'owner', seq: 12,
      state: {
        combatants: [{ actorId: 'hero-actor', characterId: 'character-1', name: 'Hero', hp: 10, maxHp: 10, temp: 2, activeEffects: [{ id: 'old', name: 'Old' }] }],
        round: 1, activeIndex: 0,
      },
    });
    const apply = vi.fn<EncounterApply>().mockResolvedValue({
      seq: 13,
      committed_seq: 13,
      character: { ...linked, runtime_revision: 11, current_hp: 6, resources: { action: 0 },
        active_effects: [{ id: 'new', name: 'New' }], turn_state: { temp_hp: 4, death_saves: { failures: 1 } } },
      state: {
        combatants: [{
          actorId: 'hero-actor', characterId: 'character-1', name: 'Hero', hp: 6, maxHp: 10, temp: 4,
          activeEffects: [{ id: 'new', name: 'New' }],
        }],
        round: 1, activeIndex: 0,
      },
    });

    const result = await persistCharacterRuntime(linked, {
      current_hp: 6,
      resources: { action: 0 },
      active_effects: [{ id: 'new', name: 'New' }],
      turn_state: { temp_hp: 4, death_saves: { failures: 1 } },
    }, apply);

    expect(patch).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledWith({
      command_id: expect.any(String),
      sheet: { character_id: linked.id, patch: { expected_runtime_revision: 10, resources: { action: 0 }, turn_state: { death_saves: { failures: 1 } } } },
      patches: [{ actor_id: 'hero-actor', set: {
        hp: 6,
        activeEffects: [{ id: 'new', name: 'New' }],
        temp: 4,
      } }],
    }, 12);
    expect(result).toMatchObject({
      current_hp: 6,
      resources: { action: 0 },
      active_effects: [{ id: 'new', name: 'New' }],
      turn_state: { temp_hp: 4, death_saves: { failures: 1 } },
    });
  });

  it('reuses the same id and both versions on explicit repeat, with no private fields in storage', async () => {
    const linked = character();
    const get = vi.spyOn(encountersApi, 'get').mockResolvedValue({
      id: 'encounter-1', name: 'Fight', owner_user_id: 'owner', seq: 12,
      state: { combatants: [{ actorId: 'player', characterId: linked.id, hp: 10, maxHp: 10, name: linked.name }], round: 1, activeIndex: 0 },
    });
    const patch = vi.spyOn(charactersV3Api, 'patchRuntime');
    const updated = { ...linked, current_hp: 4, runtime_revision: 12, resources: { private_use: 0 } };
    const apply = vi.fn<EncounterApply>().mockRejectedValueOnce(new ApiRequestError('Сеть'))
      .mockResolvedValueOnce({ seq: 14, committed_seq: 13, replayed: true, character: updated,
        state: { combatants: [], round: 1, activeIndex: 0 } });
    const send = () => persistCharacterRuntime(linked, { current_hp: 8, resources: { private_use: 0 } }, apply);
    await expect(send()).rejects.toThrow('Сеть');
    expect(apply).toHaveBeenCalledOnce();
    expect(JSON.stringify(sessionStorage)).not.toContain('private_use');
    await expect(send()).resolves.toEqual(updated);
    expect(apply.mock.calls[0]).toEqual(apply.mock.calls[1]);
    expect(get).toHaveBeenCalledOnce();
    expect(patch).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
    apply.mockRejectedValueOnce(new ApiRequestError('Устарело', 409, 'encounter_revision_conflict'));
    await expect(send()).rejects.toThrow('Устарело');
    expect(patch).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  it('fails closed without a current revision, endpoint or matching sheet acknowledgement', async () => {
    const linked = character();
    const get = vi.spyOn(encountersApi, 'get').mockResolvedValue({
      id: 'encounter-1', name: 'Fight', owner_user_id: 'owner', seq: 12,
      state: { combatants: [{ actorId: 'player', characterId: linked.id, hp: 10, maxHp: 10, name: linked.name }], round: 1, activeIndex: 0 },
    });
    const patch = vi.spyOn(charactersV3Api, 'patchRuntime');
    const apply = vi.spyOn(encountersApi, 'apply').mockRejectedValueOnce(new ApiRequestError('Старая версия', 404))
      .mockResolvedValueOnce({ seq: 13, committed_seq: 13, character: { ...linked, id: 'wrong-sheet', runtime_revision: 11 },
        state: { combatants: [], round: 1, activeIndex: 0 } });
    const payload = { current_hp: 8, resources: { action: 0 } };
    await expect(persistCharacterRuntime({ ...linked, runtime_revision: undefined }, payload)).rejects.toThrow('версию персонажа');
    expect(get).not.toHaveBeenCalled();
    await expect(persistCharacterRuntime(linked, payload)).rejects.toThrow('Старая версия');
    expect(apply).toHaveBeenCalledOnce();
    await expect(persistCharacterRuntime(linked, payload)).rejects.toThrow('не подтвердил');
    expect(apply).toHaveBeenCalledTimes(2);
    expect(patch).not.toHaveBeenCalled();
  });

  it('does not republish stale HP for an unrelated expense or charge the sheet for a known conflict', async () => {
    const linked = character();
    const apply = vi.fn<EncounterApply>();
    const patch = vi.spyOn(charactersV3Api, 'patchRuntime').mockResolvedValue({ ...linked, current_hp: 3 });
    const get = vi.spyOn(encountersApi, 'get').mockResolvedValue({
      id: 'encounter-1', name: 'Fight', owner_user_id: 'owner', seq: 12,
      state: { combatants: [{ actorId: 'hero', characterId: linked.id, hp: 3, maxHp: 10, name: linked.name }], round: 1, activeIndex: 0 },
    });
    const same = { current_hp: 10, resources: { action: 0 }, turn_state: { temp_hp: 2 }, active_effects: [{ name: 'Old', id: 'old' }] };
    await expect(persistCharacterRuntime(linked, same, apply)).resolves.toMatchObject({ current_hp: 3 });
    expect(get).not.toHaveBeenCalled();
    await expect(persistCharacterRuntime(linked, { ...same, current_hp: 8 }, apply)).rejects.toThrow('изменилось');
    expect(get).toHaveBeenCalledOnce();
    expect(patch).toHaveBeenCalledOnce();
    expect(apply).not.toHaveBeenCalled();
  });

  it('keeps HP and temporary HP aligned with an active dedicated combat envelope', async () => {
    const runtime: RuntimeState = {
      hp: { current: 9, max: 12, temp: 0 },
      resources: { action: 0 },
      maxResources: { action: 1 },
      equipment: {}, inventory: [], activeEffects: [],
      deathSaves: { successes: 0, failures: 0, stable: false, dead: false },
    };
    const actor: ActorState = {
      id: 'character-1', name: 'Hero', kind: 'playerCharacter', controllerId: 'owner',
      capabilities: { actionIds: [] },
      character: {
        abilityMods: { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 },
        profBonus: 2, level: 1,
      },
      runtime,
    };
    const ruleset: RulesetReference = {
      systemId: 'dnd5e-2024', releaseId: 'runtime-sync-test',
      contentHash: `sha256:${'a'.repeat(64)}`, errataVersion: '2024',
    };
    const world = createWorld({ id: 'solo:runtime-sync', ruleset, actors: [actor] });
    const combat: SoloCombatState = {
      schemaVersion: SOLO_COMBAT_SCHEMA_VERSION,
      characterId: actor.id,
      runtimeRevision: 4,
      world,
      catalogActions: [], sideByActorId: { [actor.id]: 'side:party' },
      actorPresentation: {}, playerActionIds: [], certifiedPlayerActionIds: [],
      monsterActionIds: {}, opportunityActionIds: {}, resourceBindings: {},
      tokens: { [actor.id]: { actorId: actor.id, position: { x: 1, y: 1 }, color: '#ffffff' } },
      boardRevision: 1, movementRemainingFt: { [actor.id]: 30 },
      initiativeBonuses: { [actor.id]: 0 }, initiative: [], log: [], outcome: 'active',
    };
    const source = {
      ...character(false), runtime_revision: 4,
      turn_state: writeSoloCombatState({ temp_hp: 0 }, combat),
    };
    const patch = vi.spyOn(charactersV3Api, 'patchRuntime').mockImplementation(async (_id, payload) => ({
      ...source,
      runtime_revision: 5,
      current_hp: payload.current_hp ?? source.current_hp,
      turn_state: payload.turn_state ?? source.turn_state,
    }));

    await persistCharacterRuntime(source, {
      current_hp: 9,
      turn_state: {
        ...(source.turn_state ?? {}),
        temp_hp: 5,
        death_saves: { successes: 0, failures: 0, stable: true, dead: false },
      },
    });

    const payload = patch.mock.calls[0][1];
    expect(payload.expected_runtime_revision).toBe(4);
    const restored = readSoloCombatState(payload.turn_state, actor.id, 5);
    expect(restored?.world.actors[actor.id].runtime.hp).toEqual({ current: 9, max: 12, temp: 5 });
    expect(restored?.world.actors[actor.id].runtime.deathSaves).toEqual({
      successes: 0, failures: 0, stable: true, dead: false,
    });
    expect(restored?.participantRuntimeRevisions?.[actor.id]).toBe(5);
  });
});
