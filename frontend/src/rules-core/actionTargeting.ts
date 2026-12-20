import type { ActionTargeting, JsonObject, Relation, RuleActionDefinition } from './domain';

export type MechanicsTargetDomain = 'world' | 'actor' | 'mixed';

export class ActionTargetingDefinitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ActionTargetingDefinitionError';
  }
}

function object(value: unknown, label: string): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ActionTargetingDefinitionError(`${label} must be an object`);
  }
  return value as JsonObject;
}

function finiteNonNegative(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new ActionTargetingDefinitionError(`${label} must be a finite non-negative number`);
  }
  return value;
}

function positiveInteger(value: unknown, fallback: number, label: string): number {
  const resolved = value === undefined ? fallback : value;
  if (!Number.isInteger(resolved) || Number(resolved) < 1) {
    throw new ActionTargetingDefinitionError(`${label} must be a positive integer`);
  }
  return Number(resolved);
}

function nonNegativeInteger(value: unknown, label: string): number {
  if (!Number.isInteger(value) || Number(value) < 0) {
    throw new ActionTargetingDefinitionError(`${label} must be a non-negative integer`);
  }
  return Number(value);
}

/** One data contract determines slot counts in the picker, sheet bridge and authority. */
export function targetSlotBounds(action: RuleActionDefinition, castLevel?: number, actorLevel?: number): {
  minTargets: number; maxTargets: number;
} {
  const targeting = action.targeting;
  if (!targeting) throw new ActionTargetingDefinitionError(`${action.id} has no targeting`);
  const tiers = targeting.targetSlotsByCharacterLevel;
  if (tiers) {
    if (!Number.isInteger(actorLevel) || Number(actorLevel) < 1 || Number(actorLevel) > 20) {
      throw new ActionTargetingDefinitionError(`${action.id} needs actor level for target slots`);
    }
    const threshold = Object.keys(tiers).map(Number).sort((a, b) => a - b)
      .filter(level => level <= Number(actorLevel)).at(-1);
    if (threshold === undefined) throw new ActionTargetingDefinitionError(`${action.id} has no slot tier`);
    const slots = tiers[String(threshold)];
    return {minTargets: slots, maxTargets: slots};
  }
  const extra = action.kind === 'spell' && targeting.additionalTargetSlotsPerSpellSlotAboveBase
    ? Math.max(0, (castLevel ?? action.spell.level) - action.spell.level)
      * targeting.additionalTargetSlotsPerSpellSlotAboveBase : 0;
  return {
    minTargets: targeting.minTargets + (targeting.minTargets === targeting.maxTargets ? extra : 0),
    maxTargets: targeting.maxTargets + extra,
  };
}

function legacyRangeFt(targeting: JsonObject): number {
  const raw = String(targeting.range ?? '');
  if (/касание|touch/i.test(raw)) return 5;
  if (/на себя|self/i.test(raw)) return 0;
  const match = raw.match(/\d+(?:[.,]\d+)?/);
  if (match) return Number(match[0].replace(',', '.'));
  const area = targeting.area;
  if (area && typeof area === 'object' && !Array.isArray(area)) {
    const size = Number((area as JsonObject).size);
    if (Number.isFinite(size) && size > 0) return size;
  }
  return 5;
}

function legacyAllowedRelations(targeting: JsonObject, fallback: Relation[]): Relation[] {
  if (targeting.allowed_relations !== undefined) return fallback;
  switch (String(targeting.filter ?? '').trim().toLowerCase()) {
    case 'self': return ['self'];
    case 'ally': return ['ally'];
    case 'ally_and_self': return ['self', 'ally'];
    case 'enemy': return ['enemy'];
    case 'neutral': return ['neutral'];
    case 'any': return ['self', 'ally', 'enemy', 'neutral'];
    default: return fallback;
  }
}

function validateArea(value: unknown): void {
  if (value === undefined) return;
  const area = object(value, 'targeting.area');
  if (!['sphere', 'cube', 'cone', 'line', 'cylinder', 'emanation'].includes(String(area.kind ?? ''))) {
    throw new ActionTargetingDefinitionError('targeting.area.kind is invalid');
  }
  const numericKeys = ['size_ft', 'radius_ft'] as const;
  const declared = numericKeys.filter((key) => area[key] !== undefined);
  if (declared.length > 1) {
    throw new ActionTargetingDefinitionError('targeting.area must declare only one numeric size authority');
  }
  if (declared.length === 1) {
    const size = finiteNonNegative(area[declared[0]], `targeting.area.${declared[0]}`);
    if (size <= 0) throw new ActionTargetingDefinitionError(`targeting.area.${declared[0]} must be positive`);
  }
  if (area.size !== undefined) {
    const size = Number(area.size);
    if (!Number.isFinite(size) || size <= 0) {
      throw new ActionTargetingDefinitionError('legacy targeting.area.size must be positive');
    }
  }
}

/**
 * Pure mechanics-to-domain compiler. Numeric geometry is authoritative when
 * present. The localized `range` fallback exists only for catalog entities
 * that have not yet migrated; it never dispatches on card/name/primitive id.
 */
export function compileMechanicsTargeting(mechanics: JsonObject): ActionTargeting {
  const targeting = object(mechanics.targeting ?? {}, 'mechanics.targeting');
  const shape = String(targeting.shape ?? 'single');
  if (!['self', 'single', 'multi', 'multiple', 'area', 'aura'].includes(shape)) {
    throw new ActionTargetingDefinitionError(`targeting.shape ${shape} is invalid`);
  }
  validateArea(targeting.area);

  const hasDomain = targeting.domain !== undefined || targeting.actor_targets !== undefined;
  let actorTargets: boolean;
  if (hasDomain) {
    if (!['world', 'actor', 'mixed'].includes(String(targeting.domain ?? ''))) {
      throw new ActionTargetingDefinitionError('targeting.domain must be world, actor, or mixed');
    }
    if (typeof targeting.actor_targets !== 'boolean') {
      throw new ActionTargetingDefinitionError('targeting.actor_targets must be boolean');
    }
    const domain = targeting.domain as MechanicsTargetDomain;
    actorTargets = targeting.actor_targets;
    const expectsExplicitActorTargets = domain === 'mixed'
      || (domain === 'actor' && shape !== 'self');
    if (actorTargets !== expectsExplicitActorTargets) {
      throw new ActionTargetingDefinitionError('targeting.domain contradicts targeting.actor_targets');
    }
  } else {
    actorTargets = shape !== 'self';
  }

  const area = shape === 'area';
  const multiple = shape === 'multi' || shape === 'multiple';
  const self = shape === 'self';
  const fallbackMaximum = area ? 8 : multiple ? 3 : 1;
  // A world-only action can explicitly declare that it consumes no actor
  // targets. This is the canonical contract used by inventory/container and
  // other target-independent actions; callers then dispatch targetIds: [].
  // Actor/self targeting remains strictly positive.
  const worldOnly = targeting.domain === 'world' && actorTargets === false;
  const maxTargets = worldOnly
    ? nonNegativeInteger(targeting.max_targets ?? 0, 'targeting.max_targets')
    : positiveInteger(targeting.max_targets, fallbackMaximum, 'targeting.max_targets');
  const minTargets = targeting.min_targets === undefined
    ? (area || !actorTargets ? 0 : 1)
    : nonNegativeInteger(targeting.min_targets, 'targeting.min_targets');
  if (minTargets > maxTargets) {
    throw new ActionTargetingDefinitionError('targeting.min_targets cannot exceed targeting.max_targets');
  }
  const additionalSlots = targeting.additional_target_slots_per_spell_slot_above_base === undefined
    ? undefined
    : positiveInteger(targeting.additional_target_slots_per_spell_slot_above_base, 1,
      'targeting.additional_target_slots_per_spell_slot_above_base');
  let levelSlots: Record<string, number> | undefined;
  if (targeting.target_slots_by_character_level !== undefined) {
    const declared = object(targeting.target_slots_by_character_level, 'targeting.target_slots_by_character_level');
    const levels = Object.keys(declared).map(Number).sort((a, b) => a - b);
    if (!levels.length || levels[0] !== 1 || levels.some(level => !Number.isInteger(level) || level < 1 || level > 20)
      || new Set(levels).size !== levels.length || maxTargets !== minTargets || additionalSlots !== undefined) {
      throw new ActionTargetingDefinitionError('character-level target slots require exact base slots and level 1');
    }
    levelSlots = {};
    let previous = 0;
    for (const level of levels) {
      const key = String(level), value = declared[key];
      if (typeof value !== 'number' || !Number.isInteger(value) || value < previous || value > 64
        || (level === 1 && value !== maxTargets)) {
        throw new ActionTargetingDefinitionError('character-level target slots must be monotone and match base slots');
      }
      levelSlots[key] = value;
      previous = value;
    }
  }
  if (targeting.allow_repeat_targets !== undefined
    && (targeting.allow_repeat_targets !== true || !actorTargets || area || self
      || Math.max(maxTargets, ...Object.values(levelSlots ?? {})) < 2)) {
    throw new ActionTargetingDefinitionError('targeting.allow_repeat_targets requires multi-slot actor targeting');
  }
  const nearFirst = targeting.additional_targets_within_ft_of_first === undefined
    ? undefined
    : finiteNonNegative(targeting.additional_targets_within_ft_of_first,
      'targeting.additional_targets_within_ft_of_first');
  if (additionalSlots !== undefined && (!actorTargets || area || self)) {
    throw new ActionTargetingDefinitionError('spell slot target scaling requires actor targets');
  }
  if (levelSlots && (!actorTargets || area || self)) {
    throw new ActionTargetingDefinitionError('character-level slots require actor targets');
  }
  if (nearFirst !== undefined && (!actorTargets || area || self || maxTargets < 2 || nearFirst === 0)) {
    throw new ActionTargetingDefinitionError('additional target distance requires multiple actor targets');
  }

  const rangeFt = targeting.range_ft === undefined
    ? legacyRangeFt(targeting)
    : finiteNonNegative(targeting.range_ft, 'targeting.range_ft');
  if (targeting.range_from_triggering_attack !== undefined
    && (targeting.range_from_triggering_attack !== true || !actorTargets || area || self || minTargets !== 1 || maxTargets !== 1)) {
    throw new ActionTargetingDefinitionError('targeting.range_from_triggering_attack requires one actor target');
  }
  const requiresLineOfSight = targeting.requires_line_of_sight === undefined
    ? !self
    : targeting.requires_line_of_sight;
  if (typeof requiresLineOfSight !== 'boolean') {
    throw new ActionTargetingDefinitionError('targeting.requires_line_of_sight must be boolean');
  }
  for (const key of ['requires_sight', 'requires_willing', 'requires_unarmored', 'requires_target_perception'] as const) {
    if (targeting[key] !== undefined && typeof targeting[key] !== 'boolean') {
      throw new ActionTargetingDefinitionError(`targeting.${key} must be boolean`);
    }
  }
  if (targeting.requires_stonework_contact !== undefined
    && targeting.requires_stonework_contact !== true) {
    throw new ActionTargetingDefinitionError('targeting.requires_stonework_contact must be true when present');
  }
  if (targeting.requires_touch !== undefined && typeof targeting.requires_touch !== 'boolean') {
    throw new ActionTargetingDefinitionError('targeting.requires_touch must be boolean');
  }
  if(targeting.requires_target_conditions_any!==undefined&&(!Array.isArray(targeting.requires_target_conditions_any)
    ||targeting.requires_target_conditions_any.length===0
    ||targeting.requires_target_conditions_any.some((value:unknown)=>typeof value!=='string'||!value.trim())
    ||new Set(targeting.requires_target_conditions_any).size!==targeting.requires_target_conditions_any.length)){
    throw new ActionTargetingDefinitionError('targeting.requires_target_conditions_any must contain unique condition IDs');
  }

  const defaultRelations: Relation[] = self ? ['self'] : ['self', 'ally', 'enemy', 'neutral'];
  let allowedRelations = legacyAllowedRelations(targeting, defaultRelations);
  if (targeting.allowed_relations !== undefined) {
    if (!Array.isArray(targeting.allowed_relations)
      || targeting.allowed_relations.some((relation) => (
        !['self', 'ally', 'enemy', 'neutral'].includes(String(relation))
      ))
      || new Set(targeting.allowed_relations).size !== targeting.allowed_relations.length) {
      throw new ActionTargetingDefinitionError('targeting.allowed_relations must contain unique actor relations');
    }
    allowedRelations = [...targeting.allowed_relations] as Relation[];
    if (self && (allowedRelations.length !== 1 || allowedRelations[0] !== 'self')) {
      throw new ActionTargetingDefinitionError(
        'self targeting requires allowed_relations to contain exactly self',
      );
    }
    if (!self && actorTargets && allowedRelations.length === 0) {
      throw new ActionTargetingDefinitionError('actor targeting requires at least one allowed relation');
    }
    if (!self && !actorTargets && allowedRelations.length !== 0) {
      throw new ActionTargetingDefinitionError('world targeting cannot allow actor relations');
    }
  }
  return {
    minTargets,
    maxTargets,
    ...(targeting.allow_repeat_targets === true ? {allowRepeatTargets: true as const} : {}),
    ...(additionalSlots !== undefined ? {additionalTargetSlotsPerSpellSlotAboveBase: additionalSlots} : {}),
    ...(levelSlots ? {targetSlotsByCharacterLevel: levelSlots} : {}),
    ...(nearFirst !== undefined ? {additionalTargetsWithinFtOfFirst: nearFirst} : {}),
    rangeFt,
    requiresLineOfSight,
    ...(targeting.requires_sight === true ? { requiresSight: true } : {}),
    ...(Array.isArray(targeting.requires_target_conditions_any)?{requiresTargetConditionsAny:[...targeting.requires_target_conditions_any] as string[]}:{}),
    ...(targeting.requires_target_perception === true ? { requiresTargetPerception: true } : {}),
    allowedRelations,
    ...(targeting.requires_willing === true ? { requiresWilling: true } : {}),
    ...(targeting.requires_unarmored === true ? { requiresUnarmored: true } : {}),
    ...(targeting.requires_touch === true ? { requiresTouch: true as const } : {}),
    ...(targeting.requires_stonework_contact === true
      ? { requiresStoneworkContact: true as const }
      : {}),
  };
}

function materializeArea(value: unknown): JsonObject | undefined {
  if (value === undefined) return undefined;
  const legacy = object(value, 'targeting.area');
  const kind = String(legacy.kind ?? legacy.shape ?? '');
  if (!['sphere', 'cube', 'cone', 'line', 'cylinder', 'emanation'].includes(kind)) {
    throw new ActionTargetingDefinitionError('targeting.area.kind is invalid');
  }
  const explicitSize = legacy.size_ft;
  const explicitRadius = legacy.radius_ft;
  const legacySize = legacy.size ?? legacy.radius;
  const numericAuthority = explicitSize !== undefined
    ? { size_ft: finiteNonNegative(explicitSize, 'targeting.area.size_ft') }
    : explicitRadius !== undefined
      ? { radius_ft: finiteNonNegative(explicitRadius, 'targeting.area.radius_ft') }
      : legacySize !== undefined
        ? (kind === 'sphere' || kind === 'cylinder'
          ? { radius_ft: finiteNonNegative(Number(legacySize), 'targeting.area.radius') }
          : { size_ft: finiteNonNegative(Number(legacySize), 'targeting.area.size') })
        : null;
  if (!numericAuthority || Object.values(numericAuthority)[0] <= 0) {
    throw new ActionTargetingDefinitionError(
      'targeting.area requires an explicit positive size authority',
    );
  }
  const { size: _size, radius: _radius, shape: _shape, ...rest } = legacy;
  return { ...rest, kind, ...numericAuthority };
}

/**
 * Runtime compatibility boundary for catalog rows created before targeting
 * became a fully declared mechanics contract. It resolves legacy geometry and
 * filters once, then emits the same explicit structure consumed by the strict
 * canonical engine. Certified source bytes remain untouched.
 */
export function materializeDeclaredMechanicsTargeting(mechanics: JsonObject): JsonObject {
  try {
    compileDeclaredMechanicsTargeting(mechanics);
    return mechanics;
  } catch {
    // Compatibility materialization below is intentionally limited to rows
    // that do not already satisfy the strict canonical declaration.
  }
  const legacy = object(mechanics.targeting, 'mechanics.targeting');
  const area = materializeArea(legacy.area);
  let shape = String(legacy.shape ?? (area ? 'area' : 'single'));
  if (shape === 'multiple') shape = 'multi';
  // A legacy world point has a range but consumes no actor targets. Do not
  // infer a point from an actor selection or from missing area geometry.
  const worldPoint = shape === 'point' && legacy.domain === 'world'
    && legacy.actor_targets === false && legacy.area === undefined && legacy.filter === undefined
    && legacy.range_ft !== undefined && (legacy.min_targets === undefined || legacy.min_targets === 0)
    && (legacy.max_targets === undefined || legacy.max_targets === 0);
  if (worldPoint) shape = 'single';
  const compatibleMechanics: JsonObject = {
    ...mechanics,
    targeting: {
      ...(worldPoint ? { allowed_relations: [] } : {}),
      ...legacy, shape, ...(area ? { area } : {}),
    },
  };
  const compiled = compileMechanicsTargeting(compatibleMechanics);
  const actorTargets = legacy.actor_targets === undefined
    ? shape !== 'self'
    : legacy.actor_targets;
  const domain = legacy.domain === undefined ? 'actor' : legacy.domain;
  return {
    ...mechanics,
    targeting: {
      ...legacy,
      shape,
      domain,
      actor_targets: actorTargets,
      min_targets: compiled.minTargets,
      max_targets: compiled.maxTargets,
      range_ft: compiled.rangeFt,
      requires_line_of_sight: compiled.requiresLineOfSight,
      allowed_relations: compiled.allowedRelations,
      ...(area ? { area } : {}),
    },
  };
}

const DECLARED_TARGETING_KEYS = [
  'shape',
  'domain',
  'actor_targets',
  'min_targets',
  'max_targets',
  'range_ft',
  'requires_line_of_sight',
  'allowed_relations',
] as const;

/**
 * Certified-content compiler. Unlike compileMechanicsTargeting, it has no
 * compatibility defaults and never parses display text such as `range`.
 * Every value that changes target legality must exist in mechanics.targeting.
 */
export function compileDeclaredMechanicsTargeting(mechanics: JsonObject): ActionTargeting {
  const targeting = object(mechanics.targeting, 'mechanics.targeting');
  const missing = DECLARED_TARGETING_KEYS.filter((key) => (
    !Object.prototype.hasOwnProperty.call(targeting, key)
  ));
  if (missing.length) {
    throw new ActionTargetingDefinitionError(
      `mechanics.targeting is missing explicit ${missing.join(', ')}`,
    );
  }

  if (targeting.shape === 'area' || targeting.area !== undefined) {
    const area = object(targeting.area, 'targeting.area');
    if (!Object.prototype.hasOwnProperty.call(area, 'kind')) {
      throw new ActionTargetingDefinitionError('targeting.area.kind must be explicit');
    }
    const numericAuthority = ['size_ft', 'radius_ft'].filter((key) => (
      Object.prototype.hasOwnProperty.call(area, key)
    ));
    if (numericAuthority.length !== 1) {
      throw new ActionTargetingDefinitionError(
        'targeting.area requires exactly one explicit size_ft or radius_ft',
      );
    }
    if (Object.prototype.hasOwnProperty.call(area, 'size')) {
      throw new ActionTargetingDefinitionError(
        'legacy targeting.area.size is not allowed in certified content',
      );
    }
  }

  return compileMechanicsTargeting(mechanics);
}
