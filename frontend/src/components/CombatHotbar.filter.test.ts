import { describe, expect, it } from 'vitest';
import { FREEUSE_SHOWCASE_KEY } from '../engine/freeuse';
import type { RuleActionDefinition } from '../rules-core/domain';
import type { SoloCombatState } from '../solo-combat/types';
import { combatActionTimingAvailability, combatHotbarResourceKeys, combatResourceOption, filterCombatActionsByResource, isCombatHotbarAction } from './CombatHotbar';

function action(id: string, resource?: string, level?: number): RuleActionDefinition {
  return {
    id,
    name: id,
    kind: id.startsWith('spell') ? 'spell' : 'action',
    mechanics: resource ? {
      activation: { mode: 'active', cost: [{ resource, amount: 1, ...(level ? { level } : {}) }] },
    } : {},
  } as RuleActionDefinition;
}

describe('combat hotbar resource filter', () => {
  it('presents ability-use pools from their bound data and preserves registered resource definitions', () => {
    const first = {...action('breath', 'uses_species-a'), name: 'Дыхание'};
    const second = {...action('charm', 'uses_item-b'), name: 'Амулет'};
    const snapshot = {catalogActions: [first, second], actionPresentation: {
      breath: {imageUrl: '/breath.png'}, charm: {imageUrl: '/charm.png'},
    }} as unknown as SoloCombatState;
    expect(combatResourceOption(snapshot, 'uses_species-a', [])).toMatchObject({label: 'Заряды: Дыхание', imageUrl: '/breath.png'});
    expect(combatResourceOption(snapshot, 'uses_item-b', [])).toMatchObject({label: 'Заряды: Амулет', imageUrl: '/charm.png'});
    expect(combatResourceOption(snapshot, 'uses_legacy', [])?.label).toBe('Заряд способности');
    const registered = {id: 'uses_item-b', label: 'Заряды кристалла'};
    expect(combatResourceOption(snapshot, 'uses_item-b', [registered])).toBe(registered);
  });
  const actions = [
    action('main', 'action'),
    action('bonus', 'bonus_action'),
    action('spell-slot', 'spell_slot', 2),
    action('spell-free', 'action'),
    action('passive'),
  ];

  it('shows every action by default and filters by exact canonical costs', () => {
    const freeuse = new Set(['spell-free']);
    expect(filterCombatActionsByResource(actions, null, freeuse)).toEqual(actions);
    expect(filterCombatActionsByResource(actions, 'action', freeuse).map(({ id }) => id))
      .toEqual(['main', 'spell-free']);
    expect(filterCombatActionsByResource(actions, 'bonus_action', freeuse).map(({ id }) => id))
      .toEqual(['bonus']);
    expect(filterCombatActionsByResource(actions, 'spell_slot_2', freeuse).map(({ id }) => id))
      .toEqual(['spell-slot']);
  });

  it('uses the declared free-use grant set instead of spell names', () => {
    expect(filterCombatActionsByResource(actions, FREEUSE_SHOWCASE_KEY, new Set(['spell-free']))
      .map(({ id }) => id)).toEqual(['spell-free']);
  });

  it.each([
    ['action-family', 'variant_of_action_id'],
    ['spell-family', 'variant_of_spell_id'],
  ])('keeps %s versions in their parent dialog, never in the hotbar', (id, parentKey) => {
    const parent = action(id, 'action');
    const child = { ...action(`${id}:version`, 'action'), mechanics: {
      activation: parent.mechanics.activation, [parentKey]: parent.id,
    } };
    const shown = [parent, child].filter(isCombatHotbarAction);
    expect(shown).toEqual([parent]);
    expect(filterCombatActionsByResource(shown, 'action', new Set())).toEqual([parent]);
    expect(child.mechanics[parentKey]).toBe(parent.id);
  });

  it('exposes class resources and Pact slots as usable hotbar filters', () => {
    const classActions = [action('flurry', 'focus'), action('font', 'sorcery_points')];
    expect(filterCombatActionsByResource(classActions, 'focus', new Set()).map(({id}) => id)).toEqual(['flurry']);
    expect(combatHotbarResourceKeys({
      action: 1, bonus_action: 1, reaction: 1, focus: 2, sorcery_points: 2,
      pact_slot_1: 2, hit_dice_d8: 2, 'freeuse-misty-step': 1,
      'uses_EFF-innate-sorcery': 1, 'uses_CARD-0491': 10,
      movement: 30, unused: 0,
    })).toEqual([
      'action', 'bonus_action', 'reaction', 'focus', 'sorcery_points', 'pact_slot_1',
      'hit_dice_d8', 'uses_EFF-innate-sorcery', 'uses_CARD-0491',
    ]);
  });

  it('shows temporary Action Surge and Quickened Spell economy with readable filters', () => {
    expect(combatHotbarResourceKeys({
      action: 1,
      action_surge_action: 1,
      quickened_spell_action: 1,
    })).toEqual(['action', 'action_surge_action', 'quickened_spell_action']);
    expect(filterCombatActionsByResource(actions, 'action_surge_action', new Set())
      .map(({ id }) => id)).toEqual(['main']);
    expect(filterCombatActionsByResource(actions, 'quickened_spell_action', new Set())
      .map(({ id }) => id)).toEqual(['spell-free']);
  });

  it('keeps reaction cards inspectable but not proactively activatable', () => {
    const reaction = {
      ...action('shield', 'reaction'),
      mechanics: {
        activation: {
          mode: 'reaction',
          cost: [{ resource: 'reaction' }, { resource: 'spell_slot', level: 1 }],
          trigger: { event: 'hit_by_attack' },
        },
      },
    } as RuleActionDefinition;

    expect(combatActionTimingAvailability(reaction)).toEqual({
      enabled: false,
      reason: 'Доступно только в окне реакции, когда по вам попадают атакой',
    });
    expect(filterCombatActionsByResource([reaction], 'reaction', new Set())).toEqual([reaction]);
  });

  it('uses declared reaction events for timing hints and never exposes unknown identifiers', () => {
    const triggered = (trigger: Record<string, unknown>) => combatActionTimingAvailability({
      ...action('other', 'reaction'), mechanics: {activation:{mode:'reaction',trigger}},
    } as RuleActionDefinition);
    expect(triggered({event:'hit_by_attack',events:['hit_by_attack','targeted_by_magic_missile']}))
      .toEqual({enabled:false, reason:'Доступно только в окне реакции, когда по вам попадают атакой или в вас направляют волшебную стрелу'});
    expect(triggered({event:'other_event'})).toEqual({enabled:false,reason:'Доступно только в окне реакции после подходящего события'});
    expect(triggered({subject:'ally',event:'damage_taken'}).reason).not.toContain('вы получаете урон');
  });
});
