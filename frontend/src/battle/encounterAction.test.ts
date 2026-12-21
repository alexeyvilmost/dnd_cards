import { describe, expect, it } from 'vitest';
import { createWorld, type ActorState, type RuleActionDefinition } from '../rules-core/domain';
import type { SheetCombatParticipantSeed } from '../character/sheetCombatSession';
import type { ForgeCharacter } from '../character/types';
import { collectSheetSpellCastOptions } from '../character/sheetSpellCastingUi';
import { UNARMED_STRIKE_CHOICE_ID, UNARMED_STRIKE_PRIMITIVE } from '../character/sheetCombatDeclaration';
import { resolveEncounterAction } from './encounterAction';

const caster = '20000000-0000-4000-8000-000000000001';
const target = '20000000-0000-4000-8000-000000000002';
const commandId = '30000000-0000-4000-8000-000000000001';
const ruleset = { systemId: 'dnd5e-2024', releaseId: 'test', contentHash: 'sha256:' + 'b'.repeat(64), errataVersion: '2024' } as const;
function participant(id: string, action?: RuleActionDefinition): SheetCombatParticipantSeed {
  const resources = { action: 1, spell_slot_1: 1 };
  const actor: ActorState = {
    id, name: id, kind: 'playerCharacter', ac: 10, controllerId: 'sheet:' + id,
    capabilities: { actionIds: action ? [action.id] : [] },
    character: { abilityMods: { str: 1, dex: 2, con: 0, int: 4, wis: 0, cha: 0 }, profBonus: 2, level: 1 },
    runtime: { hp: { current: 6, max: 12, temp: 0 }, equipment: {}, inventory: [], activeEffects: [], resources, maxResources: { ...resources } },
    ...(action?.kind === 'spell' ? { spellcastingAccess: {
      grants: [{ grantId: 'cast', actionId: action.id, sourceId: 'CLASS-wizard', access: 'always_prepared' as const,
        level: 1, spellcastingAbility: 'int' as const, slotResource: 'spell_slot_1' }], preparedSources: {},
    } } : {}),
  };
  return {
    character: { id, user_id: id, access_mode: 'owner', system_id: ruleset.systemId, current_hp: 6, max_hp: 12,
      resources, runtime_revision: 3, turn_state: { memo: 'private:' + id } } as unknown as ForgeCharacter,
    canonical: {
      actorId: id, world: createWorld({ id, ruleset, actors: [actor] }), cards: [], resourceBindings: {},
      actions: action ? [action] : [], actionFor: () => { throw Error('unused'); },
      catalog: { getAction: key => key === action?.id ? action : undefined },
    },
  };
}

function scenario(effect: Record<string, unknown>, spell = false) {
  const action: RuleActionDefinition = {
    id: 'test:' + String(effect.resolution), name: 'Проверка', sourceEntityIds: ['source'],
    ...(spell ? { kind: 'spell' as const, spell: { level: 1, sourceClass: 'wizard', components: { verbal: true, somatic: false, material: false } } }
      : { kind: 'nonSpell' as const }),
    targeting: { minTargets: 1, maxTargets: 1, rangeFt: 60, requiresLineOfSight: true, allowedRelations: ['ally', 'enemy'] },
    mechanics: { activation: { mode: 'active', cost: [{ resource: 'action' }, ...(spell ? [{ resource: 'spell_slot', level: 1, amount: 1 }] : [])] }, effects: [effect] },
  };
  const participants = [participant(caster, action), participant(target)];
  const spellOptionId = collectSheetSpellCastOptions({ runtime: participants[0].canonical, action })[0]?.id;
  return { input: { commandId, actionId: action.id, round: 2, relation: 'enemy' as const, seed: 'private-seed', spellOptionId }, participants };
}

function accepted(data: ReturnType<typeof resolveEncounterAction>) {
  if (!('preparedCommand' in data)) throw Error('no transition');
  return data.preparedCommand;
}

describe('shared encounter action worker', () => {
  it('uses the combat Attack ledger for an unarmed strike on two linked sheets', () => {
    const { input, participants } = scenario({ resolution: 'attack_roll', ability: 'str', attack_kind: 'unarmed',
      vs: 'ac', on_hit: [{ kind: 'damage', amount: '1 + str', type: 'bludgeoning' }] });
    for (const participant of participants) participant.character.current_encounter_id = 'shared';
    const action = participants[0].canonical.actions[0];
    action.mechanics.primitive = { type: UNARMED_STRIKE_PRIMITIVE };
    const choices = { [UNARMED_STRIKE_CHOICE_ID]: ['damage'] };
    const result = accepted(resolveEncounterAction({ ...input, choices }, participants));
    expect(result.participants[0].patch.resources?.action).toBe(0);
    expect(result.participants[1].patch.resources?.action).toBe(1);
    expect(result.events.some(e => e.type === 'roll')).toBe(true);
    participants[1].character.current_encounter_id = 'different';
    expect(() => resolveEncounterAction({ ...input, choices }, participants)).toThrow();
  });
  it('quotes without entropy, heals only the target and spends only the source action', () => {
    const { input, participants } = scenario({ resolution: 'auto', who: 'target', result: [{ kind: 'healing', amount: 3 }] });
    const preview = resolveEncounterAction({ ...input, relation: 'ally', seed: undefined }, participants);
    expect(preview).not.toHaveProperty('preparedCommand');
    const result = accepted(resolveEncounterAction({ ...input, relation: 'ally' }, participants));
    const [a, b] = result.participants;
    expect(a.patch.resources?.action).toBe(0);
    expect(a.patch.current_hp).toBe(6);
    expect(b.patch.resources?.action).toBe(1);
    expect(b.patch.current_hp).toBe(9);
    expect(JSON.stringify(b)).not.toContain('private:' + caster);
    expect(JSON.stringify(a)).not.toContain('private:' + target);
    expect(result.events.filter(e => e.character_id === target && e.type === 'resource_spent')).toHaveLength(0);
  });

  it('resolves a save against the actual target, charging exactly one spell slot and one action', () => {
    const { input, participants } = scenario({ resolution: 'save', who: 'target', ability: 'wis', dc: '25',
      on_fail: [{ kind: 'damage', amount: 3, type: 'fire' }], on_success: [] }, true);
    const result = resolveEncounterAction(input, participants);
    expect(result.public.save).toBe(true);
    expect(resolveEncounterAction(input, participants)).toEqual(result);
    const [a, b] = accepted(result).participants;
    expect(a.patch.resources).toMatchObject({ action: 0, spell_slot_1: 0 });
    expect(b.patch.current_hp).toBe(3);
    expect(b.patch.resources).toMatchObject({ action: 1, spell_slot_1: 1 });
    expect(() => resolveEncounterAction({ ...input, spellOptionId: 'fake' }, participants)).toThrow();
  });

  it('resolves both hit and miss, without changing either participant on rejection', () => {
    const { input, participants } = scenario({ resolution: 'attack_roll', ability: 'int', attack_kind: 'spell_ranged',
      vs: 'ac', on_hit: [{ kind: 'damage', amount: 2, type: 'fire' }] }, true);
    const before = JSON.stringify(participants);
    const resolved = Array.from({ length: 10 }, (_, n) => accepted(resolveEncounterAction({ ...input, seed: String(n) }, participants)));
    expect(new Set(resolved.map(r => r.participants[1].patch.current_hp))).toEqual(new Set([4, 6]));
    expect(() => resolveEncounterAction({ ...input, actionId: 'not-owned' }, participants)).toThrow();
    expect(() => resolveEncounterAction({ ...input, choices: { damage: ['99'] } }, participants)).toThrow();
    expect(() => resolveEncounterAction({ ...input, relation: 'neutral' }, participants)).toThrow();
    expect(JSON.stringify(participants)).toEqual(before);
  });
});
