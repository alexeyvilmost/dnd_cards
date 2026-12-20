import {combatHideIssue} from '../solo-combat/hide';
import {bindWorldItemAction} from '../rules-core/worldItemActions';
import {bindItemLightFuel} from '../rules-core/itemLight';
import {actorPassiveToggles} from '../character/actorPassiveToggles';
import SheetPassiveToggle from './SheetPassiveToggle';
import { combatActorDisplayName } from '../character/familiarLabels';
import { CharacterFormulaProvider, formulaCtxFromCharacter } from '../contexts/CharacterFormulaContext';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Backpack, Footprints, MoreHorizontal, Sparkles, Unlink, X } from 'lucide-react';
import DialogShell from './DialogShell';
import './CombatHotbar.css';
import {conditionGrantedActions} from '../engine/conditionActions';
import {grantedActionPresentation} from '../character/actionPresentation';
import {useSiteSettings} from '../settings';
import { canPay, costKey } from '../engine/cost';
import {availableResources} from '../engine/resourceRestrictions';
import { FREEUSE_SHOWCASE_KEY, isFreeusePoolKey } from '../engine/freeuse';
import { bindEquippedWeaponActionContext, weaponAttackPreview, weaponContext } from '../engine/weapon';
import {
  actorWeaponHasMasteryPrimitive,
  weaponMasteryNickUseKey,
} from '../engine/weaponMastery2024';
import type { RuleActionDefinition } from '../rules-core/domain';
import {
  lightWeaponExtraAttackEligibility,
  type LightWeaponExtraAttackIssue,
} from '../rules-core/lightWeaponExtraAttack';
import { resolveSpellAccess } from '../rules-core/spellcastingAccess';
import { parseActivationLevelRequirement } from '../rules-core/activationRequirements';
import { parseActivationCastTime } from '../rules-core/activationCastTime';
import {hasReactionTrigger} from '../rules-core/triggerOwnership';
import { applyUnarmedDamageProfileToAction } from '../rules-core/fightingStyleComplexPrimitives';
import { playerActionIdsFor, type SoloCombatState } from '../solo-combat/types';
import { canEscapeActorGrapple, canUseConditionAction } from '../solo-combat/engine';
import { combatActorMovementMode, effectiveCombatActorSpeedFt } from '../solo-combat/tacticalGrid';
import { actionCostResourceIds, findResource, resourceLabel as sharedResourceLabel, useResourceOptions, type ResourceOption } from '../utils/resources';
import SheetActionLine from './SheetActionLine';
import FreeuseSpellsTile from './FreeuseSpellsTile';
import SheetResourceTile, { sheetResourceTileOrder } from './SheetResourceTile';
import { UNTRAINED_ARMOR_SPELL_REASON } from '../character/untrainedArmor';
import { activeEffectRequirementIssue } from '../engine/actionRequirements';
import { deniedCapabilities } from '../engine/modifiers';
import { projectActionSurgeCost, projectQuickenedSpellCost } from '../engine/actionSurge';
import {
  DUAL_WIELDER_CAPABILITY,
  ownsGeneralFeatCapability,
} from '../rules-core/generalFeatDamageRuntime';
import { LIGHT_WEAPON_EXTRA_ATTACK_PRIMITIVE } from '../rules-core/weaponActionPolicies';
import HoverCard from './HoverCard';
import EffectPreview from './EffectPreview';
import type {PassiveEffect} from '../types';
import {
  COMBAT_HOTBAR_GROUPS, combatFreeuseActionIds, combatHotbarActionGroup, combatHotbarActionHasSource,
  combatHotbarResourceKeys, filterCombatActionsByResource, isCombatHotbarAction,
} from '../solo-combat/hotbarActions';
export { combatHotbarResourceKeys, filterCombatActionsByResource, isCombatHotbarAction } from '../solo-combat/hotbarActions';

function utilityPreview(name: string, description: string): PassiveEffect {
  return {id: `combat-control:${name}`, name, description, rarity: 'common', card_number: '',
    effect_type: 'passive', created_at: '', updated_at: ''};
}

function resourceLabel(resource: string): string {
  if (resource === 'spell_slot') return 'Ячейка';
  if (resource.startsWith('freeuse-')) return 'Бесплатный каст';
  return sharedResourceLabel([], resource);
}

export function actionCost(action: RuleActionDefinition): string {
  const activation = action.mechanics.activation as Record<string, unknown> | undefined;
  const costs = Array.isArray(activation?.cost) ? activation.cost as Array<Record<string, unknown>> : [];
  return costs.map((cost) => resourceLabel(String(cost.resource ?? ''))).filter(Boolean).join(' + ');
}

function actionLabel(action: RuleActionDefinition): string {
  const primitive = action.mechanics.primitive as Record<string, unknown> | undefined;
  return primitive?.type === 'weapon_attack' ? 'Атака' : action.name;
}

const TURN_RESOURCE_IDS = new Set(['action', 'bonus_action', 'reaction']);

/** Bound costs carry the exact owner of an ability-use pool; labels never decide rules. */
export function combatResourceOption(state: SoloCombatState, key: string, options: ResourceOption[]): ResourceOption | undefined {
  const registered = findResource(options, key);
  if (registered || !key.startsWith('uses_')) return registered;
  const action = state.catalogActions.find(candidate => actionCostResourceIds(candidate).includes(key));
  const presentation = action ? state.actionPresentation?.[action.id] : undefined;
  return {id: key, label: action ? `Заряды: ${action.name}` : sharedResourceLabel(options, key),
    imageUrl: presentation?.imageUrl ?? undefined, description: presentation?.description};
}

export function combatHpLabel(hp: { current: number; max: number; temp: number }): string {
  return `HP ${hp.current}/${hp.max}${hp.temp > 0 ? ` · Врем. HP +${hp.temp}` : ''}`;
}

const timingHints = {
  hit: 'вы попадаете по цели',
  miss: 'вы промахиваетесь',
  attack_missed: 'вы промахиваетесь',
  crit: 'вы наносите критический удар',
  sneak_attack_hit: 'вы попадаете скрытой атакой',
  hit_by_attack: 'по вам попадают атакой',
  targeted_by_magic_missile: 'в вас направляют волшебную стрелу',
  enemy_melee_miss: 'враг промахивается по вам в ближнем бою',
  opportunity_attack: 'враг провоцирует атаку',
  reach_entry: 'враг входит в вашу досягаемость',
  damage_taken: 'вы получаете урон',
  damage_dealt: 'вы наносите урон',
  reduced_to_0_hp: 'ваши хиты падают до нуля',
  turn_start: 'начинается ваш ход',
  turn_end: 'заканчивается ваш ход',
};

export function combatActionTimingAvailability(
  action: RuleActionDefinition,
): { enabled: boolean; reason?: string } {
  const activation = action.mechanics.activation as Record<string, unknown> | undefined;
  if (activation?.mode === 'reaction' || activation?.mode === 'triggered') {
    const trigger = activation.trigger as {subject?: string} | undefined;
    const hints = trigger?.subject && trigger.subject !== 'self' ? [] : Object.entries(timingHints)
      .filter(([event]) => hasReactionTrigger(action, event)).map(([,label]) => label);
    const kind = activation.mode === 'reaction' ? 'реакции' : 'выбора';
    const when = hints.length ? `, когда ${[...new Set(hints)].join(' или ')}` : ' после подходящего события';
    return {enabled:false, reason:`Доступно только в окне ${kind}${when}`};
  }
  const castTime = parseActivationCastTime(action.mechanics);
  if (castTime.status === 'invalid') {
    return { enabled: false, reason: 'Некорректно указано время сотворения' };
  }
  if (castTime.status === 'valid' && !castTime.policy.atomicInEncounter) {
    const unit = castTime.policy.unit === 'round'
      ? 'раунд.'
      : castTime.policy.unit === 'minute'
        ? 'мин.'
        : castTime.policy.unit === 'hour'
          ? 'ч.'
          : castTime.policy.unit;
    return {
      enabled: false,
      reason: `Время сотворения ${castTime.policy.amount} ${unit}: используйте вне пошагового боя`,
    };
  }
  return { enabled: true };
}

function currentAttackTurnKey(state: SoloCombatState, actorId: string): string | null {
  const scene = state.world.scene;
  return scene?.mode === 'encounter'
    ? `encounter:${scene.round}:${scene.activeIndex}:${actorId}`
    : null;
}

function lightExtraAttackEconomy(
  state: SoloCombatState,
  actorId: string,
): 'bonus_action' | 'attack_action' {
  const actor = state.world.actors[actorId];
  const weaponCardId = actor?.runtime.equipment.off_hand;
  if (!actor || !weaponCardId) return 'bonus_action';
  return actorWeaponHasMasteryPrimitive({
    weapon: weaponContext(actor.character, 'off', actor.runtime.equipment, actor.runtime),
    selectedWeaponTypes: actor.character.weaponMasteries,
    masteryEffects: actor.masteryEffects,
    type: 'nick',
  }) ? 'attack_action' : 'bonus_action';
}

/**
 * Projects Nick's Attack-action timing into the hotbar without mutating the
 * immutable catalog action. The command handler independently derives and
 * validates the same timing from the equipped weapon and selected mastery.
 */
export function projectCombatHotbarAction(
  state: SoloCombatState,
  action: RuleActionDefinition,
  actorId = state.characterId,
): RuleActionDefinition {
  const primitive = action.mechanics.primitive as Record<string, unknown> | undefined;
  if (primitive?.type !== LIGHT_WEAPON_EXTRA_ATTACK_PRIMITIVE
    || lightExtraAttackEconomy(state, actorId) !== 'attack_action') return action;
  const activation = action.mechanics.activation as Record<string, unknown> | undefined;
  return {
    ...action,
    mechanics: {
      ...action.mechanics,
      activation: {
        ...activation,
        mode: 'attack_entry',
        cost: [],
      },
    },
  };
}

function lightExtraAttackIssueReason(issue: LightWeaponExtraAttackIssue): string {
  switch (issue) {
    case 'already_used':
      return 'Дополнительная атака от свойства «Лёгкое» уже использована';
    case 'attack_action_not_completed':
    case 'attack_action_blocked':
    case 'attack_budget_incomplete':
      return 'Сначала завершите текущее действие «Атака»';
    case 'wrong_turn':
      return 'Подходящее действие «Атака» было совершено не в текущем ходу';
    case 'bonus_action_unavailable':
      return 'Не хватает ресурса «Бонусное действие»';
    case 'no_qualifying_light_attack':
    case 'qualifying_weapon_missing':
    case 'qualifying_weapon_not_light':
    case 'qualifying_weapon_not_equipped':
      return 'Сначала атакуйте другим экипированным лёгким оружием';
    case 'extra_weapon_missing':
    case 'extra_weapon_not_light':
    case 'extra_weapon_not_dual_wielder_eligible':
    case 'extra_weapon_not_equipped':
    case 'same_weapon':
      return 'Для дополнительной атаки нужно подходящее оружие в другой руке';
  }
}

function combatLightExtraAttackAvailability(
  state: SoloCombatState,
  actorId: string,
): { enabled: boolean; reason?: string } {
  const actor = state.world.actors[actorId];
  const currentTurnKey = currentAttackTurnKey(state, actorId);
  if (!actor || !currentTurnKey) {
    return { enabled: false, reason: 'Дополнительная атака доступна только в свой ход боя' };
  }
  const selectedWeaponCardId = actor.runtime.equipment.off_hand;
  if (!selectedWeaponCardId) {
    return { enabled: false, reason: 'Для дополнительной атаки нужно оружие в другой руке' };
  }
  const actionEconomy = lightExtraAttackEconomy(state, actorId);
  if (actionEconomy === 'attack_action'
    && (actor.runtime.firedThisTurn ?? []).includes(weaponMasteryNickUseKey(currentTurnKey))) {
    return { enabled: false, reason: 'Дополнительная атака «Быстрое» уже использована в этом ходу' };
  }
  const cards = [
    ...(actor.character.knownCards ?? []),
    ...(actor.character.equippedCards ?? []),
  ];
  const candidates = Object.values(state.world.attackActions ?? {})
    .filter((entry) => entry.actorId === actorId && entry.turnKey === currentTurnKey)
    .sort((left, right) => right.startedAtRevision - left.startedAtRevision);
  if (!candidates.length) {
    return { enabled: false, reason: 'Сначала совершите действие «Атака» лёгким оружием' };
  }
  let issue: LightWeaponExtraAttackIssue = 'attack_action_not_completed';
  for (const attackAction of candidates) {
    const eligibility = lightWeaponExtraAttackEligibility({
      attackAction: {
        id: attackAction.id,
        status: attackAction.status,
        turnKey: attackAction.turnKey,
        ...(attackAction.blockedByResolutionId
          ? { blockedByResolutionId: attackAction.blockedByResolutionId }
          : {}),
        attacksRemaining: attackAction.sequence.attacksRemaining,
        entries: attackAction.sequence.entries,
      },
      currentTurnKey,
      selectedWeaponCardId,
      cards,
      equipment: actor.runtime.equipment,
      bonusActions: actor.runtime.resources.bonus_action ?? 0,
      firedThisTurn: actor.runtime.firedThisTurn ?? [],
      actionEconomy,
      allowNonLightMeleeExtraWeapon: ownsGeneralFeatCapability(actor, DUAL_WIELDER_CAPABILITY),
    });
    if (eligibility.eligible) return { enabled: true };
    issue = eligibility.issue;
  }
  return { enabled: false, reason: lightExtraAttackIssueReason(issue) };
}

export function combatActionAvailability(
  state: SoloCombatState,
  action: RuleActionDefinition,
  actorId = state.characterId,
): { enabled: boolean; reason?: string } {
  const actor = state.world.actors[actorId];
  action=bindItemLightFuel(state.world,actorId,bindWorldItemAction(state.world,actorId,action));
  const primitive = action.mechanics.primitive as Record<string, unknown> | undefined;
  if (primitive?.type === LIGHT_WEAPON_EXTRA_ATTACK_PRIMITIVE) {
    return combatLightExtraAttackAvailability(state, actorId);
  }
  const actionCardNumber = state.actionPresentation?.[action.id]?.actionRef?.card_number;
  const isAttackEntry = !!action.attackReplacement || primitive?.type === 'weapon_attack'
    || primitive?.type === 'unarmed_strike'
    || actionCardNumber === 'action_basic_unarmed';
  const reusesOpenAttack = isAttackEntry && Object.values(state.world.attackActions ?? {}).some((entry) => (
    entry.actorId === actorId
    && entry.status === 'open'
    && entry.sequence.attacksRemaining > 0
    && !entry.blockedByResolutionId
  ));
  if ((action.mechanics.activation as Record<string, unknown> | undefined)?.counts_as === 'hide') {
    const issue = combatHideIssue(state, actorId);
    if (issue) return {enabled: false, reason: issue};
  }
  const activeEffectIssue = activeEffectRequirementIssue(action.mechanics, actor.runtime, actor.character);
  if (activeEffectIssue) return { enabled: false, reason: activeEffectIssue };
  const timing = combatActionTimingAvailability(action);
  if (!timing.enabled) return timing;
  const levelRequirement = parseActivationLevelRequirement(action.mechanics);
  if (levelRequirement.status === 'invalid') {
    return { enabled: false, reason: 'Некорректное требование уровня' };
  }
  if (levelRequirement.status === 'required'
    && actor.character.level < levelRequirement.minLevel) {
    return { enabled: false, reason: `Доступно с уровня ${levelRequirement.minLevel}` };
  }
  let spellSlotResource: string | undefined;
  if (action.kind === 'spell') {
    if (deniedCapabilities(actor.runtime, actor.passives ?? []).has('spellcasting')) {
      return { enabled: false, reason: 'В активном облике нельзя сотворять заклинания' };
    }
    if (actor.character.untrainedArmorCategories?.length) {
      return { enabled: false, reason: UNTRAINED_ARMOR_SPELL_REASON };
    }
    if (!actor.spellcastingAccess) {
      return { enabled: false, reason: 'У персонажа нет источника этого заклинания' };
    }
    const access = resolveSpellAccess({
      state: actor.spellcastingAccess,
      actionId: action.id,
      resources: availableResources(actor.runtime,actor.character,actor.passives),
    });
    if (access.status === 'rejected') {
      const reason = access.code === 'SpellResourceUnavailable'
        ? 'Нет бесплатного применения или подходящей ячейки'
        : access.code === 'SpellNotPrepared'
          ? 'Заклинание не подготовлено'
          : 'Заклинание недоступно из выбранного источника';
      return { enabled: false, reason };
    }
    // SpellcastingAccess owns selection between a grant's free-use and slot
    // payment. The shared generic cost engine still validates every remaining
    // declared cost (action economy, items, charges, and custom resources).
    spellSlotResource = access.grant.slotResource;
  }

  let mechanics = reusesOpenAttack ? action.mechanics : projectActionSurgeCost(
    action.mechanics,
    actor.runtime,
    action.kind === 'spell' ? 'spell' : 'nonspell',
  );
  mechanics = projectQuickenedSpellCost(
    mechanics,
    actor.runtime,
    action.kind === 'spell' ? 'spell' : 'nonspell',
  );
  const templateActivation = mechanics.activation as Record<string, unknown> | undefined;
  const templateCosts = Array.isArray(templateActivation?.cost)
    ? templateActivation.cost as Array<Record<string, unknown>>
    : [];
  if (templateCosts.some((cost) => cost.resource === 'equipped_weapon_ammo')) {
    try {
      const cards = [
        ...(actor.character.knownCards ?? []),
        ...(actor.character.equippedCards ?? []),
      ];
      mechanics = bindEquippedWeaponActionContext(
        mechanics,
        actor.runtime.equipment,
        new Map(cards.map((card) => [card.id, card])),
      );
    } catch (error) {
      return {
        enabled: false,
        reason: error instanceof Error ? error.message : 'Не удалось определить боеприпас оружия',
      };
    }
  }
  const activation = mechanics.activation as Record<string, unknown> | undefined;
  const costs = Array.isArray(activation?.cost) ? activation.cost as Array<Record<string, unknown>> : [];
  const genericCosts = costs.filter((cost) => {
    if (reusesOpenAttack && cost.resource === 'action') return false;
    if (action.kind !== 'spell') return true;
    const resource = String(cost.resource ?? '');
    return resource !== 'spell_slot' && costKey(cost) !== spellSlotResource;
  });
  const payable = canPay(actor.runtime, genericCosts);
  if (!payable.ok) {
    const missing = payable.missing.map((key) => (
      key.startsWith('item:') ? `предмет ${key.slice('item:'.length)}` : resourceLabel(key)
    ));
    return {
      enabled: false,
      reason: missing.length === 1
        ? `Не хватает ресурса «${missing[0]}»`
        : `Не хватает: ${missing.join(', ')}`,
    };
  }
  return { enabled: true };
}

export default function CombatHotbar({
  state, displayState = state, actorId, selectedActionId, movementMode, disabled, disabledReason,
  passiveEnabled, onPassiveToggle,
  onAction, onMove, onConditionAction, onEscape, onEndTurn, onSheet,
}: {
  state: SoloCombatState;
  /** Presentation-only progression; commands and resource availability use state. */
  displayState?: SoloCombatState;
  actorId: string;
  selectedActionId: string | null;
  movementMode: boolean;
  disabled: boolean;
  disabledReason?: string;
  passiveEnabled?: Readonly<Record<string, boolean>>;
  onPassiveToggle?: (id: string, enabled: boolean) => void;
  onAction: (action: RuleActionDefinition) => void;
  onMove: () => void;
  onConditionAction: (id: string) => void;
  onEscape?: () => void;
  onEndTurn: () => void;
  onSheet: () => void;
}) {
  const [selectedResourceId, setSelectedResourceId] = useState<string | null>(null);
  const [itemsSelected, setItemsSelected] = useState(false);
  const {entityDisplay, hideNarrativeCombatActions, hideUnavailableActions} = useSiteSettings();
  const [passivesOpen, setPassivesOpen] = useState(false);
  useEffect(() => { setSelectedResourceId(null); setItemsSelected(false); setPassivesOpen(false); }, [actorId]);
  const resourceOptions = useResourceOptions();
  const actor = state.world.actors[actorId];
  const displayedActor = displayState.world.actors[actorId] ?? actor;
  const displayedHp = displayedActor.runtime.hp;
  const hpPercent = displayedHp.max > 0 ? Math.max(0, Math.min(100, displayedHp.current / displayedHp.max * 100)) : 0;
  const grappled = Object.values(state.world.grapples).some(grapple => grapple.targetActorId === actorId);
  const movementRemaining = effectiveCombatActorSpeedFt(state, actorId) > 0 ? state.movementRemainingFt[actorId] ?? 0 : 0;
  const movementLabel = ({walk: 'Движение', climb: 'Лазание', fly: 'Полёт', swim: 'Плавание', burrow: 'Рытьё',jump:'Прыжок'} as const)[combatActorMovementMode(state, actorId)];
  const formulaContext = useMemo(() => formulaCtxFromCharacter(actor.character), [actor.character]);
  const spellcasting = actor.character.spellcastingMod == null
    ? undefined
    : {
      saveDC: 8 + actor.character.profBonus + actor.character.spellcastingMod,
      attack: actor.character.profBonus + actor.character.spellcastingMod,
    };
  const actions = playerActionIdsFor(state, actorId).flatMap((id) => {
    const action = state.catalogActions.find((candidate) => candidate.id === id);
    return action && isCombatHotbarAction(action) && combatHotbarActionHasSource(state, actorId, action) ? [action] : [];
  }).map((action) => projectCombatHotbarAction(state, action, actorId))
    .filter(action => (!hideNarrativeCombatActions || !(state.actionPresentation?.[action.id]?.actionRef?.is_narrative || state.actionPresentation?.[action.id]?.spellRef?.is_narrative))
      && (!hideUnavailableActions || combatActionAvailability(state, action, actorId).enabled));
  const passiveToggles = actorPassiveToggles(actor, state.catalogActions, state.actionPresentation, actions);
  const passiveCount = passiveToggles.length;
  const freeuseActionIds = combatFreeuseActionIds(actions, actor.runtime.maxResources, actor.spellcastingAccess);
  const freeuseResources = Object.entries(actor.runtime.maxResources)
    .filter(([key, maximum]) => maximum > 0 && isFreeusePoolKey(key)
      && actions.some(action => freeuseActionIds.has(action.id)
        && (actor.spellcastingAccess?.grants.some(grant => grant.actionId === action.id && grant.freeUseResource === key)
          || actionCostResourceIds(action).includes(key))));
  const freeuseSpells = freeuseResources.map(([key, maximum]) => ({
    spell: key.slice('freeuse-'.length),
    count: maximum,
    recharge: 'long_rest',
  }));
  const freeuseSpellRefs = freeuseResources.flatMap(([key]) => {
    const grant = actor.spellcastingAccess?.grants.find((candidate) => candidate.freeUseResource === key);
    const spell = grant ? state.actionPresentation?.[grant.actionId]?.spellRef : undefined;
    return spell ? [{ ...spell, card_number: key.slice('freeuse-'.length) }] : [];
  });
  const visibleActions = itemsSelected
    ? actions.filter(action => combatHotbarActionGroup(state, actorId, action) === 'items')
    : filterCombatActionsByResource(actions, selectedResourceId, freeuseActionIds, actor.spellcastingAccess);
  const resourceKeys = combatHotbarResourceKeys(actor.runtime.maxResources, actions, freeuseActionIds, actor.spellcastingAccess);
  const selectedResourcePresent = selectedResourceId === FREEUSE_SHOWCASE_KEY
    ? freeuseActionIds.size > 0 : !!selectedResourceId && resourceKeys.includes(selectedResourceId);
  useEffect(() => {
    if (selectedResourceId && !selectedResourcePresent) setSelectedResourceId(null);
  }, [selectedResourceId, selectedResourcePresent]);
  const selectResource = (key: string) => {
    setItemsSelected(false);
    setSelectedResourceId(current => current === key ? null : key);
  };
  const grouped = !selectedResourceId && !itemsSelected;
  const conditionActions = grouped ? conditionGrantedActions(actor.runtime).filter(action => !hideUnavailableActions || canUseConditionAction(state, actorId, action.id)) : [];
  const actionGroups = grouped
    ? COMBAT_HOTBAR_GROUPS.map(group => ({ ...group,
      actions: visibleActions.filter(action => combatHotbarActionGroup(state, actorId, action) === group.id),
    })).filter(group => group.actions.length > 0 || group.id === 'basic' && conditionActions.length > 0)
    : [{ id: 'filtered', label: itemsSelected ? 'Действия предметов' : 'Действия выбранного ресурса', actions: visibleActions }];
  const resources = resourceKeys.map((key) => [key, actor.runtime.maxResources[key]] as const)
    .sort(([left], [right]) => sheetResourceTileOrder(left, resourceOptions)
      - sheetResourceTileOrder(right, resourceOptions) || left.localeCompare(right));
  const turnResources = resources.filter(([key]) => TURN_RESOURCE_IDS.has(key));
  const characterResources = [...resources.filter(([key]) => !TURN_RESOURCE_IDS.has(key)),
    ...(freeuseResources.length > 0 ? [[FREEUSE_SHOWCASE_KEY,0] as const] : [])]
    .sort(([left],[right])=>sheetResourceTileOrder(left,resourceOptions)-sheetResourceTileOrder(right,resourceOptions)||left.localeCompare(right));
  const hasCharacterResources = characterResources.length > 0 || freeuseResources.length > 0;
  const resourceTiles = (entries: typeof resources) => entries.map(([key, maximum]) => key === FREEUSE_SHOWCASE_KEY ? (
    <FreeuseSpellsTile key={key} runtime={actor.runtime} freeuseSpells={freeuseSpells} spells={freeuseSpellRefs}
      resourceOptions={resourceOptions} selected={selectedResourceId === FREEUSE_SHOWCASE_KEY}
      onSelect={() => selectResource(FREEUSE_SHOWCASE_KEY)}/>
  ) : (
    <SheetResourceTile
      key={key}
      resourceId={key}
      option={combatResourceOption(state, key, resourceOptions)}
      current={actor.runtime.resources[key] ?? 0}
      maximum={maximum}
      resourceContext={actor.character}
      selected={selectedResourceId === key}
      onSelect={() => selectResource(key)}
    />
  ));
  return (
    <CharacterFormulaProvider value={formulaContext}>
    <section className="combat-hotbar combat-hotbar--compact" aria-label="Панель действий">
      <div className="combat-hotbar__resource-dock">
      <div className="combat-hotbar__resource-filter combat-hotbar__turn-resources" role="group" aria-label="Ресурсы хода">
        {resourceTiles(turnResources)}
      </div>
      {hasCharacterResources && <div className="combat-hotbar__resource-filter combat-hotbar__character-resources" role="group" aria-label="Ресурсы персонажа">
        {resourceTiles(characterResources)}
      </div>}
      <div className="combat-hotbar__tools" role="group" aria-label="Управление полем">
        <HoverCard disabled={passivesOpen} content={<EffectPreview effect={utilityPreview('Пассивы',
          'Открывает переключаемые пассивы персонажа. Выберите, какие предложения и способности использовать в бою. Переключение сохраняет настройку и не тратит действия или ресурсы.')} disableHover />}>
        <button type="button" className={`res-tile combat-hotbar__tool${passivesOpen ? ' res-tile--selected' : ''}`}
          aria-label="Пассивы" aria-haspopup="dialog" aria-expanded={passivesOpen}
          onClick={() => setPassivesOpen(true)}><Sparkles aria-hidden="true" /></button>
        </HoverCard>
        <HoverCard content={<EffectPreview effect={utilityPreview(movementLabel,
          `Выберите способ передвижения, затем укажите клетку на поле. Оставшееся передвижение: ${movementRemaining} фт. Стоимость пути и доступность клеток проверяются при выборе маршрута.`)} disableHover />}>
        <button type="button" className={`res-tile combat-hotbar__tool${movementMode ? ' res-tile--selected' : ''}`}
          disabled={disabled || movementRemaining <= 0} aria-label={`${movementLabel}: ${movementRemaining} фт.`}
          aria-description="Выбрать способ передвижения" aria-pressed={movementMode} onClick={onMove}>
          <Footprints aria-hidden="true" />
          <span className="combat-hotbar__movement-remaining" aria-hidden="true">{movementRemaining}</span>
        </button>
        </HoverCard>
        <HoverCard content={<EffectPreview effect={utilityPreview('Рюкзак',
          'Показывает все действия, предоставляемые предметами: применение, заряды и заклинания предметов. Недоступные действия можно изучить в превью. Повторное нажатие возвращает все действия.')} disableHover />}>
        <button type="button" className={`res-tile combat-hotbar__tool${itemsSelected ? ' res-tile--selected' : ''}`}
          aria-label="Рюкзак" aria-pressed={itemsSelected}
          onClick={() => { setSelectedResourceId(null); setItemsSelected(current => !current); }}>
          <Backpack aria-hidden="true" />
        </button>
        </HoverCard>
      </div>
      </div>
      <div className="combat-hotbar__resources">
        <div className="combat-hotbar__character-summary">
          <div className="combat-hotbar__portrait-frame">
            <span className="combat-hotbar__portrait" aria-label={combatActorDisplayName(displayedActor)}>
              {displayState.tokens[actorId]?.tokenUrl
                ? <img src={displayState.tokens[actorId].tokenUrl} alt="" />
                : combatActorDisplayName(displayedActor).slice(0, 1)}
            </span>
            <button type="button" className="combat-hotbar__sheet" onClick={onSheet}
              aria-label="Открыть лист персонажа"><MoreHorizontal aria-hidden="true" /></button>
            {grappled && onEscape && <button type="button" className="combat-hotbar__escape"
              disabled={disabled || !canEscapeActorGrapple(state, actorId)} onClick={onEscape}
              aria-label="Освободиться" aria-description="Действие: проверка Атлетики или Акробатики">
              <Unlink aria-hidden="true" />
            </button>}
          </div>
          <div className="combat-hotbar__hp" role="progressbar" aria-label="Хиты"
            aria-valuemin={0} aria-valuemax={displayedHp.max} aria-valuenow={displayedHp.current}
            aria-valuetext={combatHpLabel(displayedHp)}>
            <span className="combat-hotbar__hp-fill" style={{width: `${hpPercent}%`}} />
            <b>{displayedHp.current} / {displayedHp.max}</b>
          </div>
          <span className="combat-hotbar__temp-hp" aria-label="Временные хиты">
            {displayedHp.temp > 0 ? `Врем. хиты +${displayedHp.temp}` : null}
          </span>
        </div>
      </div>

      <div className="combat-hotbar__content">
      <div className={`combat-hotbar__actions cs-action-tiles site-scrollbar${grouped ? ' is-grouped' : ''}${entityDisplay.actions === 'row' ? ' is-row-view' : ''}`} role="group" aria-label="Действия персонажа">
        {actionGroups.map(group => <div className="combat-hotbar__action-group" key={group.id}
          role="group" aria-label={group.label} data-action-group={group.id}>
        {group.id === 'basic' && conditionActions.map(action => <div className="combat-sheet-action" key={action.id}>
          <SheetActionLine touchPreview="disabled" name={action.name} variant={entityDisplay.actions} actionRef={grantedActionPresentation({...action, mechanics: {effects: action.effects, activation: {mode: 'active', cost: [{resource: 'movement', amount: Math.floor(effectiveCombatActorSpeedFt(state, actorId) * action.movementFraction)}]}}})} sourceLabel="Действие состояния"
            disabled={disabled || !canUseConditionAction(state, actorId, action.id)} disabledTitle={disabledReason ?? 'Недостаточно перемещения или сейчас действие недоступно'}
            onActivate={() => onConditionAction(action.id)}/>
          <span className="combat-hotbar__action-label">{action.name}</span>
        </div>)}
        {group.actions.map((action) => {
          const availability = combatActionAvailability(state, action, actorId);
          const presentation = state.actionPresentation?.[action.id];
          const heldCards = (['main_hand', 'off_hand'] as const)
            .flatMap((slot) => {
              const cardId = actor.runtime.equipment[slot];
              const cards = [
                ...(actor.character.knownCards ?? []),
                ...(actor.character.equippedCards ?? []),
              ];
              return cardId ? cards.filter((card) => card.id === cardId) : [];
            });
          const actionRef = presentation?.actionRef
            ? applyUnarmedDamageProfileToAction(
              presentation.actionRef,
              actor.passives ?? [],
              {
                holdingWeaponOrShield: heldCards.some((card) => (
                  card.type === 'weapon' || card.type === 'shield' || card.defense_type === 'shield'
                )),
                wearingArmorOrShield: Object.values(actor.runtime.equipment).some(id =>
                  [...(actor.character.knownCards ?? []), ...(actor.character.equippedCards ?? [])]
                    .some(card => card.id === id && card.defense_type != null)),
                variables: actor.character.variables,
                abilityMods: actor.character.abilityMods,
              },
            )
            : undefined;
          const projectedActionRef = actionRef
            && (action.mechanics.primitive as Record<string, unknown> | undefined)?.type
              === LIGHT_WEAPON_EXTRA_ATTACK_PRIMITIVE
            ? {
              ...actionRef,
              mechanics: {
                ...(actionRef.mechanics ?? {}),
                activation: action.mechanics.activation,
              },
            }
            : actionRef;
          const actionDisabled = disabled || !availability.enabled;
          const reason = availability.reason ?? (disabled ? disabledReason ?? 'Сейчас действие недоступно' : undefined);
          const weaponPreview = weaponAttackPreview(
            action.mechanics,
            actor.character,
            actor.runtime.equipment,
            actor.runtime,
            actor.passives ?? [],
          ) ?? undefined;
          const isGenericWeaponAttack = (action.mechanics.primitive as Record<string, unknown> | undefined)?.type === 'weapon_attack';
          const displayedWeaponName = isGenericWeaponAttack ? weaponPreview?.weaponName : undefined;
          const contextualActionRef = projectedActionRef && displayedWeaponName
            ? { ...projectedActionRef, name: `${displayedWeaponName} — атака` }
            : projectedActionRef;
          const displayedName = displayedWeaponName ?? actionLabel(action);
          return (
            <div
              key={action.id}
              className={`combat-sheet-action${selectedActionId === action.id ? ' is-selected' : ''}`}
              data-action-id={action.id}
            >
              <SheetActionLine
                name={displayedName}
                touchPreview="disabled"
                hideSpellAvailability
                imageUrl={presentation?.imageUrl}
                sourceLabel={presentation?.sourceLabel ?? (action.kind === 'spell' ? 'Заклинание' : 'Действие')}
                description={contextualActionRef?.description ?? presentation?.description}
                level={presentation?.spellRef?.level}
                actionRef={contextualActionRef}
                runtime={actor.runtime}
                itemRef={[...(actor.character.knownCards ?? []),...(actor.character.equippedCards ?? [])].find(card=>
                  action.sourceEntityIds.includes(card.id) || (isGenericWeaponAttack && card.id===actor.runtime.equipment.main_hand))}
                weaponAttackPreview={weaponPreview}
                spellRef={presentation?.spellRef}
                spellcasting={spellcasting}
                variant={entityDisplay.actions}
                disabled={actionDisabled}
                disabledTitle={reason}
                onActivate={() => onAction(action)}
              />
              <span className="combat-hotbar__action-label">{displayedName}</span>
            </div>
          );
        })}</div>)}
        {visibleActions.length === 0 && conditionActions.length === 0 && (
          <p className="combat-hotbar__empty-filter">{itemsSelected ? 'Нет действий предметов' : selectedResourceId ? 'Нет действий для этого ресурса' : 'Нет действий'}</p>
        )}
      </div>
      </div>

      <button type="button" className="combat-end-turn" disabled={disabled} onClick={onEndTurn}>Завершить ход</button>
    </section>
    {passivesOpen && createPortal(<DialogShell label="Пассивы" wrap onCancel={() => setPassivesOpen(false)}>
      <div className="combat-hotbar-passive-dialog">
        <header><h2>Пассивы</h2><button type="button" aria-label="Закрыть пассивы" onClick={() => setPassivesOpen(false)}><X aria-hidden="true" /></button></header>
        <div className="combat-hotbar-passive-dialog__list site-scrollbar">
          {passiveToggles.map((toggle) => {
            const enabled = passiveEnabled?.[toggle.id] ?? toggle.defaultEnabled;
            return <SheetPassiveToggle key={toggle.id} toggle={toggle}
              enabled={enabled} onChange={(id, value) => onPassiveToggle?.(id, value)}/>;
          })}
          {!passiveCount && <p className="combat-hotbar__empty-filter">Нет переключаемых пассивов</p>}
        </div>
      </div>
    </DialogShell>, document.body)}
    </CharacterFormulaProvider>
  );
}
