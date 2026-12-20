import { describe, expect, it } from 'vitest';
import {
  ActionTargetingDefinitionError,
  compileDeclaredMechanicsTargeting,
  compileMechanicsTargeting,
  materializeDeclaredMechanicsTargeting,
  targetSlotBounds,
} from './actionTargeting';
import type { JsonObject, RuleActionDefinition } from './domain';

function explicitTargeting(overrides: JsonObject = {}): JsonObject {
  return {
    targeting: {
      domain: 'actor',
      actor_targets: true,
      range_ft: 30,
      allowed_relations: ['enemy'],
      requires_line_of_sight: true,
      shape: 'single',
      ...overrides,
    },
  };
}

describe('compileMechanicsTargeting', () => {
  it('compiles content-owned repeated slots, upcast slots and first-target proximity', () => {
    expect(compileMechanicsTargeting(explicitTargeting({
      shape:'multiple',min_targets:1,max_targets:3,allow_repeat_targets:true,
      additional_target_slots_per_spell_slot_above_base:1,
      additional_targets_within_ft_of_first:30,
    }))).toMatchObject({allowRepeatTargets:true,additionalTargetSlotsPerSpellSlotAboveBase:1,
      additionalTargetsWithinFtOfFirst:30});
    expect(() => compileMechanicsTargeting(explicitTargeting({allow_repeat_targets:true,max_targets:1})))
      .toThrow(/allow_repeat_targets/);
    expect(() => compileMechanicsTargeting(explicitTargeting({additional_targets_within_ft_of_first:0,max_targets:3})))
      .toThrow(/additional target distance/);
  });
  it('compiles numeric mechanics geometry without consulting identity or display text', () => {
    const first = compileMechanicsTargeting({
      id: 'localized-a', name: 'Касание — не авторитетно',
      ...explicitTargeting(),
    });
    const second = compileMechanicsTargeting({
      id: 'unrelated-b', name: 'Self 999 feet — also not authoritative',
      ...explicitTargeting(),
    });
    expect(first).toEqual(second);
    expect(first).toEqual({
      minTargets: 1,
      maxTargets: 1,
      rangeFt: 30,
      requiresLineOfSight: true,
      allowedRelations: ['enemy'],
    });
  });

  it('treats both legacy and explicit self shapes as requiring no command target ids', () => {
    expect(compileMechanicsTargeting({
      targeting: { shape: 'self', range: 'На себя' },
    })).toMatchObject({ minTargets: 0, rangeFt: 0, requiresLineOfSight: false });
    expect(compileMechanicsTargeting({
      targeting: {
        domain: 'actor', actor_targets: false, shape: 'self', range_ft: 0,
        allowed_relations: ['self'], requires_line_of_sight: false,
      },
    })).toEqual({
      minTargets: 0,
      maxTargets: 1,
      rangeFt: 0,
      requiresLineOfSight: false,
      allowedRelations: ['self'],
    });
  });

  it('projects legacy relation filters without inspecting action identity', () => {
    expect(compileMechanicsTargeting({
      targeting: { shape: 'single', range: '60 feet', filter: 'enemy' },
    })).toMatchObject({ allowedRelations: ['enemy'] });
    expect(compileMechanicsTargeting({
      targeting: { shape: 'single', range: 'touch', filter: 'ally_and_self' },
    })).toMatchObject({ allowedRelations: ['self', 'ally'] });
  });

  it('compiles a data-owned world area and keeps actor relations empty', () => {
    expect(compileMechanicsTargeting({
      targeting: {
        domain: 'world', actor_targets: false, shape: 'area', range_ft: 10,
        min_targets: 0, max_targets: 1, allowed_relations: [],
        requires_line_of_sight: false,
        area: { kind: 'sphere', radius_ft: 5 },
      },
    })).toEqual({
      minTargets: 0,
      maxTargets: 1,
      rangeFt: 10,
      requiresLineOfSight: false,
      allowedRelations: [],
    });
  });

  it('supports an explicit world-only action with zero actor targets', () => {
    expect(compileDeclaredMechanicsTargeting({
      targeting: {
        domain: 'world', actor_targets: false, shape: 'single',
        min_targets: 0, max_targets: 0, range_ft: 0,
        requires_line_of_sight: false, allowed_relations: [],
      },
    })).toEqual({
      minTargets: 0, maxTargets: 0, rangeFt: 0,
      requiresLineOfSight: false, allowedRelations: [],
    });
  });

  it.each([
    [{ domain: 'world', actor_targets: true }, /contradicts/],
    [{ domain: 'actor', actor_targets: false, shape: 'single' }, /contradicts/],
    [{ domain: 'planar', actor_targets: true }, /domain/],
    [{ shape: 'hex' }, /shape/],
    [{ range_ft: Number.NaN }, /range_ft/],
    [{ range_from_triggering_attack: false }, /range_from_triggering_attack/],
    [{ range_from_triggering_attack: true, max_targets: 2 }, /range_from_triggering_attack/],
    [{ allowed_relations: ['enemy', 'enemy'] }, /unique/],
    [{ domain: 'actor', actor_targets: false, shape: 'self', allowed_relations: [] }, /exactly self/],
    [{ domain: 'actor', actor_targets: false, shape: 'self', allowed_relations: ['ally'] }, /exactly self/],
    [{ area: { kind: 'sphere', radius_ft: 5, size_ft: 10 } }, /one numeric size/],
  ] as const)('rejects malformed or contradictory targeting %#', (overrides, pattern) => {
    expect(() => compileMechanicsTargeting(explicitTargeting(overrides as JsonObject)))
      .toThrow(pattern);
  });

  it('exposes a stable definition error type', () => {
    expect(() => compileMechanicsTargeting(explicitTargeting({ range_ft: -1 })))
      .toThrow(ActionTargetingDefinitionError);
  });
});

describe('materializeDeclaredMechanicsTargeting', () => {
  it('adapts explicit world points without inferring missing areas or actor targets', () => {
    const point = { shape: 'point', domain: 'world', actor_targets: false, range_ft: 5 };
    const compiled = materializeDeclaredMechanicsTargeting({ targeting: point });
    expect(compileDeclaredMechanicsTargeting(compiled)).toMatchObject({
      minTargets: 0, maxTargets: 0, allowedRelations: [], rangeFt: 5,
    });
    expect(point.shape).toBe('point');
    for (const bad of [{ actor_targets: true }, { domain: 'actor' }, { range_ft: undefined },
      { allowed_relations: ['enemy'] }, { max_targets: 1 }, { filter: 'ally' }]) {
      expect(() => materializeDeclaredMechanicsTargeting({ targeting: { ...point, ...bad } }))
        .toThrow(ActionTargetingDefinitionError);
    }
    expect(() => compileDeclaredMechanicsTargeting(
      materializeDeclaredMechanicsTargeting({ targeting: { ...point, shape: 'area' } }),
    )).toThrow(ActionTargetingDefinitionError);
  });

  it('preserves an already strict declaration including supported shape aliases', () => {
    const declared: JsonObject = {
      targeting: {
        shape: 'multiple', domain: 'actor', actor_targets: true,
        min_targets: 1, max_targets: 11, range_ft: 120,
        requires_line_of_sight: true, allowed_relations: ['enemy'],
      },
    };
    expect(materializeDeclaredMechanicsTargeting(declared)).toBe(declared);
    expect((materializeDeclaredMechanicsTargeting(declared).targeting as JsonObject).shape)
      .toBe('multiple');
  });

  it('turns legacy self and single declarations into strict canonical contracts', () => {
    const self = materializeDeclaredMechanicsTargeting({ targeting: { shape: 'self' } });
    const enemy = materializeDeclaredMechanicsTargeting({
      targeting: { shape: 'single', range: '60 feet', filter: 'enemy' },
    });

    expect(() => compileDeclaredMechanicsTargeting(self)).not.toThrow();
    expect(self.targeting).toMatchObject({
      shape: 'self', domain: 'actor', actor_targets: false, min_targets: 0,
      max_targets: 1, range_ft: 5, requires_line_of_sight: false,
      allowed_relations: ['self'],
    });
    expect(() => compileDeclaredMechanicsTargeting(enemy)).not.toThrow();
    expect(enemy.targeting).toMatchObject({
      domain: 'actor', actor_targets: true, min_targets: 1, max_targets: 1,
      range_ft: 60, requires_line_of_sight: true, allowed_relations: ['enemy'],
    });
  });

  it('normalizes legacy area shape and size aliases', () => {
    const cone = materializeDeclaredMechanicsTargeting({
      targeting: {
        shape: 'area', range: 'self', filter: 'enemy',
        area: { kind: 'cone', size: 15 },
      },
    });
    const sphere = materializeDeclaredMechanicsTargeting({
      targeting: { range: '120 feet', area: { shape: 'sphere', radius: 20 } },
    });

    expect((cone.targeting as JsonObject).area).toEqual({ kind: 'cone', size_ft: 15 });
    expect((sphere.targeting as JsonObject)).toMatchObject({
      shape: 'area', area: { kind: 'sphere', radius_ft: 20 },
    });
    expect(() => compileDeclaredMechanicsTargeting(cone)).not.toThrow();
    expect(() => compileDeclaredMechanicsTargeting(sphere)).not.toThrow();
  });
});

describe('compileDeclaredMechanicsTargeting', () => {
  const certified = (): JsonObject => ({
    targeting: {
      domain: 'actor',
      actor_targets: true,
      shape: 'single',
      min_targets: 1,
      max_targets: 1,
      range_ft: 30,
      requires_line_of_sight: true,
      allowed_relations: ['enemy'],
      range: 'локализованный текст не участвует',
    },
  });

  it('compiles a complete declaration without display-text inference', () => {
    expect(compileDeclaredMechanicsTargeting(certified())).toEqual({
      minTargets: 1,
      maxTargets: 1,
      rangeFt: 30,
      requiresLineOfSight: true,
      allowedRelations: ['enemy'],
    });
  });

  it('projects the explicit Touch marker without consulting localized range text', () => {
    const mechanics = certified();
    (mechanics.targeting as JsonObject).range_ft = 5;
    (mechanics.targeting as JsonObject).requires_touch = true;
    (mechanics.targeting as JsonObject).range = 'arbitrary display copy';
    expect(compileDeclaredMechanicsTargeting(mechanics)).toMatchObject({
      rangeFt: 5,
      requiresTouch: true,
    });
  });

  it.each([
    'shape', 'domain', 'actor_targets', 'min_targets', 'max_targets',
    'range_ft', 'requires_line_of_sight', 'allowed_relations',
  ])('rejects omission of %s instead of using a default', (key) => {
    const mechanics = certified();
    delete (mechanics.targeting as JsonObject)[key];
    expect(() => compileDeclaredMechanicsTargeting(mechanics)).toThrow(/missing explicit/);
  });

  it('rejects legacy area.size and requires one numeric area authority', () => {
    const legacy = certified();
    (legacy.targeting as JsonObject).shape = 'area';
    (legacy.targeting as JsonObject).area = { kind: 'cone', size: 15 };
    expect(() => compileDeclaredMechanicsTargeting(legacy)).toThrow(/size_ft or radius_ft/);

    (legacy.targeting as JsonObject).area = { kind: 'cone', size_ft: 15 };
    expect(() => compileDeclaredMechanicsTargeting(legacy)).not.toThrow();
  });
});

describe('character-level target slots', () => {
  const mechanics=explicitTargeting({shape:'multiple',min_targets:1,max_targets:1,
    allow_repeat_targets:true,target_slots_by_character_level:{1:1,5:2,11:3,17:4}});
  it('compiles monotone tiers and resolves exact attack slots from actor level',()=>{
    const targeting=compileMechanicsTargeting(mechanics);
    const action:RuleActionDefinition={id:'spell:beams',name:'Beams',kind:'spell',
      sourceEntityIds:['spell:beams'],spell:{level:0},mechanics,targeting};
    expect([1,4,5,10,11,16,17,20].map(level=>targetSlotBounds(action,undefined,level).maxTargets))
      .toEqual([1,1,2,2,3,3,4,4]);
    expect(()=>targetSlotBounds(action)).toThrow('needs actor level');
  });
  it('rejects tiers that drift from the base or decrease later',()=>{
    expect(()=>compileMechanicsTargeting(explicitTargeting({shape:'multiple',min_targets:1,max_targets:1,
      allow_repeat_targets:true,target_slots_by_character_level:{1:2,5:3}})))
      .toThrow('monotone');
    expect(()=>compileMechanicsTargeting(explicitTargeting({shape:'multiple',min_targets:1,max_targets:1,
      allow_repeat_targets:true,target_slots_by_character_level:{1:1,5:2,11:1}})))
      .toThrow('monotone');
  });
});
