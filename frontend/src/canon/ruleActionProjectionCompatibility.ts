import { materializeDeclaredMechanicsTargeting } from '../rules-core/actionTargeting';
import type { JsonObject } from '../rules-core/domain';

function object(value: unknown): JsonObject | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : null;
}

/**
 * Legacy temporary forms declared only the range mode on physical attacks.
 * The engine expects weapon_melee / weapon_ranged for these fixed attacks.
 * Keep ambiguous modes invalid and never edit the immutable source object.
 */
export function materializeFixedAttackKinds(mechanics: JsonObject): JsonObject {
  if (typeof mechanics.requires_active_effect !== 'string' || !mechanics.requires_active_effect.trim()
    || !Array.isArray(mechanics.effects)) return mechanics;
  let changed = false;
  const effects = mechanics.effects.map((raw) => {
    const effect = object(raw);
    if (effect?.resolution !== 'attack_roll' || effect.vs !== 'ac'
      || (effect.ability !== 'str' && effect.ability !== 'dex')
      || !Number.isSafeInteger(effect.attack_bonus_override)
      || !Array.isArray(effect.on_hit)
      || !effect.on_hit.some((hit) => object(hit)?.kind === 'damage' && object(hit)?.amount !== undefined)
      || effect.on_hit.some((hit) => object(hit)?.dice === 'weapon')
      || (effect.attack_kind !== 'melee' && effect.attack_kind !== 'ranged')) return raw;
    changed = true;
    return { ...effect, attack_kind: `weapon_${effect.attack_kind}` };
  });
  return changed ? { ...mechanics, effects } : mechanics;
}

export function isDeclaredActiveAction(mechanics: JsonObject): boolean {
  const activation = object(mechanics.activation);
  return activation?.mode === 'active'
    && Array.isArray(activation.cost)
    && Array.isArray(mechanics.effects);
}

function declaresActorInteraction(candidate: unknown): boolean {
  const effect = object(candidate);
  if (!effect) return false;
  if (effect.who === 'target' || effect.resolution === 'attack_roll') return true;
  if (effect.resolution === 'save' && effect.who !== 'self') return true;
  const result = Array.isArray(effect.result) ? effect.result : [];
  return result.some((payload) => object(payload)?.who === 'target');
}

/** Shared catalog-to-sheet boundary. Certified actions retain strict targeting. */
export function materializeCatalogActionMechanics(source: JsonObject, id: string, isSpell = false): JsonObject {
  const mechanics = isSpell ? source : materializeFixedAttackKinds(source);
  if (mechanics.targeting !== undefined) return materializeDeclaredMechanicsTargeting(mechanics);
  if (!isDeclaredActiveAction(mechanics)) return mechanics;
  if ((mechanics.effects as unknown[]).some(declaresActorInteraction)) {
    throw new Error(`${id} interacts with an actor but declares no mechanics.targeting`);
  }
  return {
    ...mechanics,
    targeting: {
      shape: 'single', domain: 'world', actor_targets: false,
      min_targets: 0, max_targets: 0, range_ft: 0,
      requires_line_of_sight: false, allowed_relations: [],
    },
  };
}
