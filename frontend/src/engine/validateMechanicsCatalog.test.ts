import { describe, expect, it } from 'vitest';
import { validateMechanics } from './validateMechanics';

type Data = Record<string, unknown>;

const valid = (mechanics: Data) => validateMechanics(mechanics, {
  id: 'catalog-check', name: 'Catalog check', kind: 'passive_effect',
}).valid;
const payload = (value: Data) => valid({ effects: [{ resolution: 'auto', result: [value] }] });

describe('catalog schema and executable declarations', () => {
  it('distinguishes a condition identity from a runtime immunity payload', () => {
    const immunity = { kind: 'condition_immunity', condition: 'charmed', source_creature_types: ['fey'] };
    expect(valid(immunity)).toBe(true);
    expect(valid({ ...immunity, condition: 'frightened', source_creature_types: ['fiend'] })).toBe(true);
    expect(valid({ ...immunity, condition: ' ' })).toBe(false);
    expect(valid({ ...immunity, source_creature_types: [] })).toBe(false);
    expect(valid({ condition: 'charmed' })).toBe(false);
    expect(valid({ condition: { id: 'charmed' } })).toBe(true);
  });

  it('restricts immediate duration to a valid runtime boon', () => {
    const boon = {
      kind: 'boon', die: '1d10', applies_to: ['ability_check'], timing: ['after_failure'],
      duration: { type: 'immediate' }, refund_on_failure: { amount: 1, resource: 'pool' },
    };
    expect(valid(boon)).toBe(true);
    expect(valid({ ...boon, timing: 'before_roll', die: '1d6' })).toBe(true);
    expect(valid({ ...boon, timing: ['unknown'] })).toBe(false);
    expect(valid({ ...boon, die: '2d6' })).toBe(false);
    expect(valid({ ...boon, refund_on_failure: { resource: 'pool', amount: 0 } })).toBe(false);
    expect(valid({ duration: boon.duration })).toBe(false);
  });

  it('checks primitive-specific policy and rejects undeclared fields', () => {
    const policy = { connection_range_ft: 100, reappear_range_ft: 30, ritual_casting_added_seconds: 600 };
    const primitive = { type: 'wild_companion', policy };
    expect(valid({ primitive })).toBe(true);
    expect(valid({ primitive: { ...primitive, policy: { ...policy, reappear_range_ft: 0 } } })).toBe(false);
    expect(valid({ primitive: { type: 'wild_companion' } })).toBe(false);
    expect(valid({ primitive: { type: 'unarmed_strike' } })).toBe(true);
    expect(valid({ primitive: { type: 'unarmed_strike', policy } })).toBe(false);
  });

  it('checks action triggers without offering them as event-bus listeners', () => {
    const trigger = (spec: Data, extra: Data = {}) => validateMechanics({
      activation: { mode: 'triggered', trigger: spec, cost: [] }, ...extra,
    }, { id: 'check', name: 'Check', kind: 'action' }).valid;
    const failure = { events: ['ability_check_failed'] };
    const grant = { effects: [{ resolution: 'auto', result: [{ kind: 'grant_effect', value: 'boon' }] }] };
    expect(trigger(failure, grant)).toBe(true);
    expect(trigger(failure, { ...grant, targeting: { shape: 'single' } })).toBe(false);
    expect(trigger(failure)).toBe(false);
    expect(trigger({ events: ['attack_missed'], attack_roll_bonus_die: 8 })).toBe(true);
    expect(trigger({ events: ['enemy_melee_miss'], melee_counterattack: true })).toBe(true);
    expect(trigger({ events: ['enemy_melee_miss'] })).toBe(false);
    expect(trigger({ events: ['attack_missed'], attack_roll_bonus_die: 101 })).toBe(false);
    expect(trigger({ event: 'ability_check_failed' })).toBe(false);
  });

  it('limits gear, on-use and character creation choices to their supported declarations', () => {
    const choice = { kind: 'choice', id: 'test', count: 1 };
    const item = { source: 'item', items: [{ id: 'a', temporary_until: 'long_rest' }] };
    expect(payload({ ...choice, options: item })).toBe(true);
    expect(payload({ ...choice, options: { source: 'item', items: [] } })).toBe(false);
    for (const source of ['equipped_weapon', 'target_equipped_weapon']) {
      expect(payload({ ...choice, options: { source, filter: ['dagger'] } })).toBe(true);
      expect(payload({ ...choice, options: { source, filter: 'dagger' } })).toBe(false);
    }
    const use = { ...choice, resolution: 'on_use', options: { source: 'explicit',
      items: [{ id: 'a', grants: [{ kind: 'temp_hp', amount: 2 }] }] } };
    expect(valid({ effects: [use] })).toBe(true);
    expect(valid({ effects: [{ ...use, options: { source: 'unknown' } }] })).toBe(false);
    const mastery = { kind: 'grant_weapon_mastery' };
    expect(valid({ effects: [{ ...choice, options: { source: 'weapon' }, grant: mastery }] })).toBe(true);
    expect(payload(mastery)).toBe(false);
  });

  it('validates bound item payment and ability checks for spell grants', () => {
    const cast = (override: Data) => payload({ kind: 'grant_spell', value: 'sample', casting_override: override });
    const item = { resource: 'item', card_id: 'a', bound_self_item: true, amount: 1 };
    expect(cast({ add_costs: [item, { resource: 'focus', amount: 2 }] })).toBe(true);
    expect(cast({ add_costs: [{ ...item, bound_self_item: false }] })).toBe(false);
    expect(cast({ add_costs: [{ ...item, resource: 'focus' }] })).toBe(false);
    expect(cast({ pre_action_check: { ability: 'int', dc: 10, skill: 'arcana' }, requires_unknown_spell: true })).toBe(true);
    expect(cast({ pre_action_check: { ability: 'xxx', dc: 10 } })).toBe(false);
    expect(cast({ pre_action_check: { ability: 'int', dc: 0 } })).toBe(false);
  });

  it('admits only implemented profile options and operations', () => {
    const profile = { kind: 'weapon_attack_profile', weapon_selectors: [{ category: 'simple', mode: 'melee' }] };
    expect(payload({ ...profile, ability_options: ['str', 'dex'] })).toBe(true);
    expect(payload({ ...profile, minimum_damage_dice: 'martial_arts_die' })).toBe(true);
    expect(payload({ ...profile, ability_options: ['wis'] })).toBe(false);
    expect(payload({ ...profile, minimum_damage_dice: '0d4' })).toBe(false);
    const modifier = (roll: string, op: string) => payload({ kind: 'modifier', op, value: 1, applies_to: { roll } });
    expect(modifier('prof_bonus', 'add')).toBe(true);
    expect(modifier('prof_bonus', 'deny')).toBe(false);
    expect(modifier('movement', 'deny')).toBe(true);
    expect(modifier('movement', 'set')).toBe(false);
  });
});
