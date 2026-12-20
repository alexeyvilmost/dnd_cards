import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import {applyIncomingDamage} from '../engine/execute';
import {collectModifiers} from '../engine/modifiers';
import type {Monster} from '../monsters/types';
import type {Card} from '../types';
import type {ExecuteContext, RuntimeState} from '../mvp/contracts';
import {compileMonsterInstance} from './monsterCompiler';

type Phases = NonNullable<Monster['ai']['health_phases']>;
const pack = JSON.parse(readFileSync(new URL('../../../backend/roguelikecontent/urvin_expansion.json', import.meta.url), 'utf8')) as {
  encounters: {slug: string; phases: Phases}[];
  synergies: {aura: string; modifier: {applies_to: {roll: string}; value: number}}[];
};
function encounter(phases: Phases) {
  const {actor} = compileMonsterInstance({monster: {
    id: 'm', name: 'Страж', slug: 'test', description: '', size: 'medium', creature_type: 'beast',
    alignment: '', challenge_rating: '1', armor_class: 11, max_hp: 100, speed: 30, initiative_bonus: 0,
    proficiency_bonus: 2, abilities: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    action_ids: [], effect_ids: [], token_url: '', source: 'test', created_at: '', updated_at: '',
    ai: {health_phases: phases},
  }, instanceId: 'target', actions: [], effects: []});
  const ctx: ExecuteContext = {character: actor.character, selfId: actor.id, passives: actor.passives,
    rng: () => { throw Error('A phase must not draw dice'); }, nextId: () => 'fx'};
  return {state: actor.runtime, ctx};
}

describe('persisted health phases', () => {
  it.each(pack.encounters)('$slug changes after final damage and only once per threshold', ({phases}) => {
    const {state, ctx} = encounter(phases);
    state.hp.temp = 10;
    const shielded = applyIncomingDamage(state, 60, ctx, {damageReduction: 20});
    expect(shielded.state.hp.current).toBe(70);
    expect(shielded.state.activeEffects).toHaveLength(0);
    const first = applyIncomingDamage(shielded.state, 70 - Math.floor(100 * phases[0].threshold), ctx);
    expect(first.state.activeEffects.map(e => e.name)).toEqual([phases[0].name]);
    expect(first.events.some(e => e.type === 'effect_applied')).toBe(true);
    const reloaded: RuntimeState = JSON.parse(JSON.stringify(first.state));
    reloaded.hp.current = 100;
    const second = applyIncomingDamage(reloaded, 99, ctx);
    expect(second.state.activeEffects.map(e => e.name)).toEqual(phases.map(p => p.name));
    for (const phase of phases) {
      expect(collectModifiers(second.state, ctx.passives ?? [], {roll: phase.modifier.roll}).modifiers)
        .toContainEqual(expect.objectContaining({value: phase.modifier.value, source: phase.name}));
    }
    expect(applyIncomingDamage(state, 110, ctx).state.activeEffects).toHaveLength(0);
    expect(state.activeEffects).toHaveLength(0);
  });
  it('rejects duplicate identities and invalid thresholds', () => {
    const [phase] = pack.encounters[0].phases;
    expect(() => encounter([phase, phase])).toThrow();
    expect(() => encounter([{...phase, threshold: 1}])).toThrow();
  });
});

it.each(pack.synergies)('checks current gear for $aura, including after unequipping', ({modifier}) => {
  const {state, ctx} = encounter([]);
  const gear = ['light', 'heavy', 'shield'].map(defense_type => ({
    id: defense_type, type: defense_type === 'shield' ? 'shield' : 'chest', defense_type,
  } as Card));
  const character = {...ctx.character, knownCards: gear};
  const opts = {roll: modifier.applies_to.roll, filter: {ability: 'con'}};
  state.activeEffects = [{id: 'aura', name: 'Аура', source: 'test', mechanics: {
    effects: [{resolution: 'auto', result: [{...modifier, requires_context: true}]}],
  }}];
  const get = () => collectModifiers(state, [], {...opts, evalCtx: {state, character}}).modifiers;
  expect(get()).toHaveLength(0);
  const matches = gear.filter(card => {
    state.equipment = card.type === 'shield' ? {off_hand: card.id} : {body: card.id};
    return get().some(m => m.value === modifier.value);
  });
  expect(matches.length).toBeGreaterThan(0);
  expect(matches.length).toBeLessThan(3);
  expect(collectModifiers(state, [], opts).modifiers).toHaveLength(0);
  state.equipment = {};
  expect(get()).toHaveLength(0);
});
