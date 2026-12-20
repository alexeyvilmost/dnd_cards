/**
 * Сбор модификаторов броска из активных эффектов и пассивок.
 *
 * Фаза C: единый formula-aware путь + вычисление обстоятельств (when).
 * - значение модификатора вычисляется через evaluate() (поддержка формул/переменных:
 *   rage_bonus, martial_arts_die и т.п.), а не берётся только как литерал;
 * - payload.when проверяется через circumstances.matchesWhen (если передан evalCtx).
 * Старый экспорт collectRollModifiers сохранён как обёртка (см. низ файла).
 */
import type { AdvantageState, RollModifier, RuntimeState } from '../mvp/contracts';
import { conditionModifierPayloads, conditionRule } from './conditions';
import {perceivesWithoutSight} from '../rules-primitives/sensePerception';
import { payloadsOf } from './mechanicsView';
import { evaluate, type FormulaContext } from './formula';
import { matchesWhen,suppressedConditionsOf, type EvalContext } from './circumstances';
import { ROLL_RULE_OPS } from './rollRules';

type Dict = Record<string, unknown>;

/** d20-тесты, которым соответствует правило с applies_to.roll:'d20' (любой бросок к20). */
const D20_TESTS = new Set(['attack', 'saving_throw', 'ability_check', 'initiative']);
const MODIFIER_KINDS = new Set<NonNullable<RollModifier['kind']>>([
  'base', 'ability', 'proficiency', 'expertise', 'effect',
]);

/**
 * Engine-derived facts available to structured modifier filters. The index
 * signature preserves legacy content keys while canonical rules use the typed
 * fields below instead of names, UI flags, or localized descriptions.
 */
export interface ModifierQueryFacts {
  attackFromBehind?:boolean;
  [key: string]: unknown;
  attackKind?: 'weapon' | 'spell' | 'unarmed';
  /** Damage follows a successful attack roll, including spell attacks. */
  attackDamage?: boolean;
  weaponCategory?: 'melee' | 'ranged';
  /** Identity/type of the weapon selected by the authoritative equipment state. */
  weaponId?: string;
  spellId?: string;
  weaponType?: string;
  attackRange?: 'melee' | 'ranged';
  wearingArmor?: boolean;
  extraAttackSource?: 'light_property' | 'other' | 'none';
  abilityModifierAlreadyIncluded?: boolean;
  /** Immutable weapon/profile facts derived by the engine, never accepted from UI input. */
  weaponHasThrownProperty?: boolean;
  weaponWieldedInTwoHands?: boolean;
  otherWeaponEquipped?: boolean;
  weaponDamageLine?: 'base' | 'extra' | 'none';
  /** Stable defender identity for target-locked effects such as Vex. */
  targetActorId?: string;
  /** Board-proven ally within5ft of the target, excluding incapacitated allies. */
  nearbyEligibleAllyToTarget?: boolean;
  /** Exact damage packet type for spell-source die and resistance policies. */
  damageType?: string;
}

export interface CollectOptions {
  roll: string;
  filter?: ModifierQueryFacts;
  /** Контекст формул. Без него формульные значения (rage_bonus, переменные) мягко пропускаются. */
  formulaCtx?: FormulaContext;
  /** Контекст обстоятельств. Без него when-условия НЕ блокируют (обратная совместимость). */
  evalCtx?: EvalContext;
}

/** @deprecated Бинарная свёртка порядко-зависима ([adv,dis,adv]→adv). Используйте
 *  foldAdvantage(hasAdv, hasDis) с накоплением флагов (C7). Оставлена для совместимости. */
export function combineAdvantage(current: AdvantageState, op: string): AdvantageState {
  if (op !== 'advantage' && op !== 'disadvantage') return current;
  if (current === 'none') return op as AdvantageState;
  if (current === op) return current;
  return 'none';
}

/** RAW 2024: при наличии И преимущества, И помехи они полностью аннулируются (none)
 *  независимо от числа источников и порядка; иначе — присутствующий вид. */
export function foldAdvantage(hasAdvantage: boolean, hasDisadvantage: boolean): AdvantageState {
  if (hasAdvantage && hasDisadvantage) return 'none';
  if (hasAdvantage) return 'advantage';
  if (hasDisadvantage) return 'disadvantage';
  return 'none';
}

/** C5: не-аддитивная операция над ЗНАЧЕНИЕМ (Foundry-модель). set — override; multiply — ×;
 *  upgrade — «не ниже» (max); downgrade — «не выше» (min). priority упорядочивает применение. */
export interface ModifierOp {
  op: 'set' | 'multiply' | 'upgrade' | 'downgrade';
  value: number;
  priority: number;
  source: string;
}

/** Аккумулятор сбора: помимо свёрнутого advantage несёт флаги наличия — чтобы
 *  межпроходное объединение (collected + projected) тоже было порядко-независимым (C7).
 *  ops (C5) — не-аддитивные операции над значением (скорость/КД/…); в d20-бросках не применяются. */
export interface CollectResult {
  modifiers: RollModifier[];
  advantage: AdvantageState;
  hasAdvantage: boolean;
  hasDisadvantage: boolean;
  ops: ModifierOp[];
  /** op:'auto_fail' — запрошенный спасбросок автоматически провален (Парализован/Ошеломлён/…). */
  autoFail: boolean;
  /** op:'deny' — запрошенная способность (action/bonus_action/reaction/concentration) запрещена (Недееспособен). */
  denied: boolean;
  /** Правила бросков (reroll/set_die/crit_range/outcome/on_roll/minimum_die/die_bonus/explode), см. engine/rollRules.ts. */
  rules: Dict[];
}

/** Ключ фильтра эффекта, отсутствующий в запросе = НЕ матч (R2). */
function matchFilter(effectFilter: Dict | undefined, queryFilter: Dict | undefined): boolean {
  if (!effectFilter || Object.keys(effectFilter).length === 0) return true;
  if (!queryFilter) return false;
  for (const [k, v] of Object.entries(effectFilter)) {
    if (Array.isArray(v)) {
      if (!v.includes(queryFilter[k])) return false;
    } else if (queryFilter[k] !== v) return false;
  }
  return true;
}

function collectFromPayload(
  payload: Dict,
  opts: CollectOptions,
  sourceName: string,
  out: CollectResult,
  runtime: RuntimeState,
): void {
  if (payload.kind !== 'modifier') return;
  // Equipment-dependent rules require actual loadout facts, even in projections.
  if (payload.requires_context === true && !opts.evalCtx) return;
  if(typeof payload.once_per_turn==='string'&&runtime.firedThisTurn?.includes(payload.once_per_turn))return;
  // Health-gated modifiers belong to the carrier's live runtime, including
  // saves and reactions. Temporary hit points never change this threshold.
  if (payload.hp_fraction_at_most !== undefined) {
    const threshold = payload.hp_fraction_at_most;
    const {current, max} = runtime.hp;
    if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 1
      || !Number.isFinite(current) || !Number.isFinite(max) || max <= 0 || current < 0
      || current > max * threshold) return;
  }
  // scope:'target' — проекция на атакующего носителя (фаза E); к своим броскам не относится.
  if (String(payload.scope ?? 'self') === 'target') return;
  const applies = payload.applies_to as Dict | undefined;
  if (!applies) return;
  // Гейт по roll: точное совпадение ИЛИ правило с applies_to.roll:'d20' — на любой d20-тест.
  const rollMatch = applies.roll === opts.roll
    || (applies.roll === 'd20' && D20_TESTS.has(String(opts.roll)));
  if (!rollMatch) return;
  if (!matchFilter(applies.filter as Dict | undefined, opts.filter)) return;

  // Обстоятельства (§5.5): применяем модификатор только если when выполнено.
  // whenCtx строим лишь при наличии evalCtx — иначе matchesWhen не блокирует.
  const whenCtx: EvalContext | undefined = opts.evalCtx
    ? { ...opts.evalCtx, advantageSoFar: out.advantage }
    : undefined;
  if (!matchesWhen(payload.when as Dict[] | undefined, whenCtx)) return;

  // Правило броска (reroll/set_die/crit_range/outcome/on_roll/minimum_die/die_bonus/explode) — не числовой
  // модификатор: складываем сырой payload, интерпретирует roll.ts / расчёт урона.
  if (ROLL_RULE_OPS.has(String(payload.op ?? ''))) { out.rules.push(payload); return; }

  if (payload.op === 'advantage' || payload.op === 'disadvantage') {
    if (payload.op === 'advantage') out.hasAdvantage = true;
    else out.hasDisadvantage = true;
    out.advantage = foldAdvantage(out.hasAdvantage, out.hasDisadvantage);
    return;
  }
  // Не-числовые маркеры (self-scope): автопровал спаса, запрет способности хода. Проходят те же
  // гейты (roll/filter/when/scope), что и adv/dis — фильтр по roll уже отсеял чужие цели.
  if (payload.op === 'auto_fail') { out.autoFail = true; return; }
  if (payload.op === 'deny') { out.denied = true; return; }
  if ((payload.op == null || payload.op === 'add') && payload.value != null) {
    const raw = String(payload.value).replace(/^\+/, '');
    let value: number | undefined;
    try {
      const r = evaluate(raw, opts.formulaCtx ?? {});
      value = typeof r === 'number' ? r : undefined;
    } catch {
      // Формула ссылается на недоступную переменную / битая — мягко пропускаем модификатор.
      value = undefined;
    }
    if (value != null && !Number.isNaN(value) && value !== 0) {
      const declaredKind = String(payload.modifier_kind ?? '');
      // `prof_bonus` is itself a semantic rules primitive: unlike a localized
      // source label it safely identifies proficiency wherever content uses it.
      const kind = MODIFIER_KINDS.has(declaredKind as NonNullable<RollModifier['kind']>)
        ? declaredKind as NonNullable<RollModifier['kind']>
        : (raw.toLowerCase() === 'prof_bonus' || raw.toLowerCase() === 'prof'
          ? 'proficiency'
          : undefined);
      out.modifiers.push({
        value,
        source: String(payload.source ?? sourceName),
        ...(typeof payload.reason === 'string' && payload.reason ? { reason: payload.reason } : {}),
        ...(kind ? { kind } : {}),
      });
    }
    return;
  }
  // C5: не-аддитивная алгебра над значением (скорость 0 у Схвачен, ×2 скорость Ускорения, «КД не ниже N»).
  if (payload.op === 'set' || payload.op === 'multiply' || payload.op === 'upgrade' || payload.op === 'downgrade') {
    if (payload.value == null) return;
    let value: number | undefined;
    try {
      const r = evaluate(String(payload.value).replace(/^\+/, ''), opts.formulaCtx ?? {});
      value = typeof r === 'number' ? r : undefined;
    } catch {
      value = undefined;
    }
    if (value == null || Number.isNaN(value)) return;
    out.ops.push({ op: payload.op, value, priority: Number(payload.priority ?? 0) || 0, source: String(payload.source ?? sourceName) });
  }
}

/**
 * Единый сбор модификаторов броска (бой + лист). Formula-aware, учитывает when.
 */
export function collectModifiers(
  state: RuntimeState,
  passives: Dict[],
  opts: CollectOptions,
): CollectResult {
  const suppressed=suppressedConditionsOf(state);
  const out: CollectResult = {
    modifiers: [],
    advantage: 'none',
    hasAdvantage: false,
    hasDisadvantage: false,
    ops: [],
    autoFail: false,
    denied: false,
    rules: [],
  };

  for (const effect of state.activeEffects) {
    const src = effect.name || 'эффект';
    for (const payload of payloadsOf(effect.mechanics)) {
      collectFromPayload(payload, {
        ...opts,
        ...(opts.evalCtx ? { evalCtx: {
          ...(opts.evalCtx ?? {}),
          conditionSourceId: effect.sourceId,
          conditionOwnerId: effect.ownerId ?? opts.evalCtx?.rollerActorId,
        } } : {}),
      }, src, out, state);
      // Состояние (kind:'condition') влияет на броски по правилам 2024.
      if (payload.kind === 'condition' && payload.value&&!suppressed.has(String(payload.value))) {
        // Condition-owned `when` predicates are always evaluated fail-closed,
        // even at legacy call sites that omit an EvalContext.  The exact
        // source is instance data, never inferred from the condition name.
        const conditionOpts: CollectOptions = {
          ...opts,
          evalCtx: {
            ...(opts.evalCtx ?? {}),
            conditionSourceId: effect.sourceId,
            // Runtime collection is always for the condition carrier. Prefer
            // persisted ownership, fall back to the stable roller identity.
            conditionOwnerId: effect.ownerId ?? opts.evalCtx?.rollerActorId,
          },
        };
        const owner = conditionOpts.evalCtx?.conditionOwnerId;
        const other = conditionOpts.evalCtx?.rollTargetActorId;
        const distance = owner && other ? conditionOpts.evalCtx?.distancesFt?.[owner]?.[other] : undefined;
        if (opts.roll === 'attack' && conditionRule(String(payload.value))?.worldFacts?.cannot_see
          && perceivesWithoutSight(state, passives, distance)) continue;
        for (const rule of conditionModifierPayloads(String(payload.value))) {
          collectFromPayload({ kind: 'modifier', ...rule }, conditionOpts, String(payload.value), out, state);
        }
      }
    }
  }

  for (const mech of passives) {
    // Активируемые/реактивные/триггерные способности вносят свои модификаторы ТОЛЬКО при
    // использовании — становясь runtime-эффектом (первый цикл по activeEffects), а не пассивно.
    // Пассивный пул несёт лишь всегда-действующие механики (mode:passive или без activation).
    // Иначе «Большая форма» (+1 размер / +10 скорости on-use) и любая активируемая способность
    // со стат-модификатором «залипали» бы как постоянные (C: размер/скорость раздувались бы).
    const mode = ((mech as Dict).activation as Dict | undefined)?.mode;
    if (mode != null && mode !== 'passive') continue;
    const src = String((mech as Dict).name ?? 'пассивка');
    for (const payload of payloadsOf(mech)) {
      collectFromPayload(payload, opts, src, out, state);
    }
  }

  return out;
}

const OP_REASON: Record<ModifierOp['op'], string> = {
  multiply: 'множитель', downgrade: 'не выше', upgrade: 'не ниже', set: 'установлено',
};
const OP_ORDER: Record<ModifierOp['op'], number> = { multiply: 0, downgrade: 1, upgrade: 2, set: 3 };

/**
 * C5: свести ЗНАЧЕНИЕ с учётом не-аддитивной алгебры. Порядок (Foundry): base + аддитивы, затем
 * multiply (×), downgrade (min), upgrade (max), set (override); внутри группы — по возрастанию
 * priority (наибольший priority применяется последним и перекрывает для set/min/max). Возвращает
 * итог и op-части (дельты) для popover. Для d20-бросков НЕ применяется — там модификаторы аддитивны.
 */
export function foldModifiers(base: number, result: CollectResult): { value: number; parts: RollModifier[] } {
  const parts: RollModifier[] = [...result.modifiers];
  let value = base + result.modifiers.reduce((s, m) => s + m.value, 0);
  const ops = [...result.ops].sort((a, b) => (OP_ORDER[a.op] - OP_ORDER[b.op]) || (a.priority - b.priority));
  for (const op of ops) {
    const before = value;
    if (op.op === 'multiply') value = Math.trunc(value * op.value);
    else if (op.op === 'downgrade') value = Math.min(value, op.value);
    else if (op.op === 'upgrade') value = Math.max(value, op.value);
    else value = op.value; // set (override)
    if (value !== before) parts.push({ value: value - before, source: op.source, reason: OP_REASON[op.op] });
  }
  return { value, parts };
}

/**
 * Compatibility wrapper retained for historical call sites.  It accepts the
 * complete collection context so rules-core cannot accidentally erase formula
 * or circumstance inputs while crossing the legacy adapter boundary.
 */
export function collectRollModifiers(
  state: RuntimeState,
  passives: Dict[],
  appliesTo: CollectOptions,
): CollectResult {
  return collectModifiers(state, passives, appliesTo);
}

/** Способности экономики хода, которые могут запрещаться состояниями/командами. */
const ACTION_CAPABILITIES = ['action', 'bonus_action', 'reaction', 'concentration', 'movement', 'spellcasting'] as const;

/** Множество запрещённых способностей (op:'deny') из активных состояний/эффектов (Недееспособность). */
export function deniedCapabilities(state: RuntimeState, passives: Dict[] = []): Set<string> {
  const out = new Set<string>();
  for (const cap of ACTION_CAPABILITIES) {
    if (collectModifiers(state, passives, { roll: cap }).denied) out.add(cap);
  }
  return out;
}

/** Generic capability/relation query used by rules-core adapters. Conditions
 * declare the denied capability and source predicates in mechanics; callers
 * provide only explicit actor/board facts. */
export function conditionCapabilityDenied(
  state: RuntimeState,
  capability: string,
  evalCtx: EvalContext,
  passives: Dict[] = [],
): boolean {
  return collectModifiers(state, passives, { roll: capability, evalCtx }).denied;
}
