import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Moon, Sun, Swords } from 'lucide-react';
import type { EncounterApply } from '../battle/encountersApi';
import { charactersV3Api, type CharacterEventRow } from '../character/api';
import { persistCharacterRuntime } from '../character/runtimePersistence';
import { roguelikeApi } from '../roguelike/api';
import { activeRunId, notifyRunUpdated,runCharacter } from '../roguelike/navigation';
import SheetWeaponMasteryDialog from './SheetWeaponMasteryDialog';
import { characterToDraft } from '../character/forgeHelpers';
import { fighterRestMasteryChoices, validateMasteryRestSelection } from '../roguelike/masteryRest';
import {
  collectActionUsesRecharge,
  collectActionUsesRecovery,
  type GrantedAction,
} from '../character/actionSheet';
import type { AssembledCharacter } from '../character/assemble';
import { collectItemMechanics } from '../character/attunement';
import { useGrantedActions } from '../character/grantedActions';
import { collectFreeuseRecharge, collectFreeuseRecovery } from '../engine/freeuse';
import {
  buildCharacterContext,
  alignRuntimeHp,
  forgeToRuntimeState,
  writeRulesEngineRuntimeTurnState,
} from '../character/runtime';
import {
  buildResourceRuntimePatch,
  collectPassiveMechanics,
} from '../character/resourceInit';
import type { ForgeCharacter } from '../character/types';
import type { CharacterRuleState } from '../character/rules/types';
import { buildResourceRecharge, buildResourceRecovery } from '../engine/resources';
import { hitDiceResourceKey, hitDieSides } from '../engine/resources';
import {
  endTurn,
  longRest,
  resolveTurnBoundaryOffers,
  shortRest,
  spendHitDie,
  startTurn,
} from '../engine/turn';
import { applySourceTurnBoundary } from '../engine/sourceTurnExpiry';
import { canPay } from '../engine/cost';
import { executeAction } from '../engine/execute';
import { describeMechanicsLine } from '../engine/describeMechanics';
import { emptyDeathSaves } from '../character/death';
import type { EngineEvent, ReactionOffer, RuntimeState } from '../mvp/contracts';
import { useDiceDialog } from '../contexts/DiceDialogContext';
import { useChoiceDialog } from '../contexts/ChoiceDialogContext';
import { useReactionPrompt } from '../contexts/ReactionPromptContext';
import {
  collectLongRestPreparationChoices,
  writeSheetSpellPreparation,
} from '../character/sheetSpellPreparation';
import {
  applySheetPreparedSpellSwap,
  collectSheetPreparedSpellSwapPolicies,
  type PreparedSpellSwapSelection,
} from '../character/sheetSpellPreparationRest';
import {
  applySheetSlotRecoverySelections,
  collectSheetSlotRecoveryPolicies,
  slotRecoveryPickerState,
} from '../character/sheetRestDecisions';
import { clearSheetCombatSession } from '../character/sheetCombatSession';
import { writeSoloCombatState } from '../solo-combat/persistence';
import { fetchBasicActions } from '../character/basicActions';
import { loadSheetCombatParticipant } from '../character/sheetCombatTargetRuntime';
import { newSheetRuntimeCommandId } from '../character/sheetCombatSession';
import {
  persistedSourceTurnCharacterIds,
  prepareSheetNextTurnAtomicCommit,
} from '../character/sheetNextTurn';
import {
  commitPreparedSheetAtomicWorld,
  type PreparedSheetAtomicWorldCommit,
} from '../character/sheetAtomicWorldCommit';
import { commitSheetRuntimeCommand } from '../character/sheetRuntimeCommand';
import { sheetCompanionRetryPolicy } from '../character/sheetCompanionInteraction';
import type { Card } from '../types';
import { prepareSheetRestCommit } from '../character/sheetRestCommit';
import { readPendingRestCommit, writePendingRestCommit, type PendingRestCommit } from '../character/pendingRestCommit';

interface Props {
  character: ForgeCharacter;
  assembled: AssembledCharacter;
  ruleState: CharacterRuleState;
  onUpdated: (c: ForgeCharacter) => void;
  onEvents?: (events: EngineEvent[]) => void;
  /** Reconciles journal rows already persisted by an atomic turn transition. */
  onPersistedEvents?: (rows: CharacterEventRow[]) => void;
  compact?: boolean;
  /** Вызывается после успешного долгого отдыха (диалог действий отдыха). */
  onLongRestComplete?: () => void;
  encounterApply?: EncounterApply;
  disabledReason?: string;
  itemCards?: readonly Card[];
  /** Reuse a parent surface's resolved grant_action cards when available. */
  grantedActions?: readonly GrantedAction[];
  /** Coordinates turn/rest writes with sibling action surfaces. */
  onBusyChange?: (busy: boolean) => void;
  /** A surrounding runtime panel may own the same initial resource projection. */
  autoSyncResources?: boolean;
}

/** Pure adapter used by the real sheet: action mechanics remain the authority. */
export function collectSheetActionUseRestPolicies(
  assembled: AssembledCharacter,
  itemCards: readonly Card[] = [],
  grantedActions: Parameters<typeof collectActionUsesRecharge>[2] = [],
) {
  return {
    recharge: collectActionUsesRecharge(assembled, itemCards, grantedActions),
    recovery: collectActionUsesRecovery(assembled, itemCards, grantedActions),
  };
}

/** A rest starts a new timeline and cannot retain an old combat continuation. */
export function clearCombatContinuationsForRest(
  turnState: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  return clearSheetCombatSession(writeSoloCombatState(turnState, null));
}

export default function SheetRestButtons({
  character,
  assembled,
  ruleState,
  onUpdated,
  onEvents,
  onPersistedEvents,
  compact,
  onLongRestComplete,
  encounterApply,
  disabledReason,
  itemCards = [],
  grantedActions: providedGrantedActions,
  onBusyChange,
  autoSyncResources = true,
}: Props) {
  const [busy, setBusyState] = useState(false);
  const setBusy = useCallback((next: boolean) => {
    setBusyState(next);
    onBusyChange?.(next);
  }, [onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  const [shortRestDraft, setShortRestDraft] = useState<{ state: RuntimeState; events: EngineEvent[] } | null>(null);
  const [shortRestSelections, setShortRestSelections] = useState<Record<string, number[]>>({});
  const [shortRestSpellSwapSelections, setShortRestSpellSwapSelections] = useState<
    Record<string, PreparedSpellSwapSelection>
  >({});
  const [shortRestError, setShortRestError] = useState<string | null>(null);
  const hitDieRolls = useRef<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pendingRest, setPendingRest] = useState<PendingRestCommit | null>(() => readPendingRestCommit(character.id));
  const lastRestGranted = useRef(true);
  const [pendingAtomicTurn, setPendingAtomicTurn] = useState<PreparedSheetAtomicWorldCommit | null>(null);
  const syncAttemptedFor = useRef<string | null>(null);
  const diceDialog = useDiceDialog();
  const choiceDialog = useChoiceDialog();
  const [masteryRestDraft, setMasteryRestDraft] = useState<Record<string, string[]> | null>(null);
  const masteryRestChoices = fighterRestMasteryChoices(assembled.pendingChoices);
  let masteryRestError: string | undefined;
  if (masteryRestDraft) {
    try { validateMasteryRestSelection(masteryRestChoices, characterToDraft(character).resolvedChoices, masteryRestDraft); }
    catch (e) { masteryRestError = e instanceof Error ? e.message : 'Проверьте выбор оружия'; }
  }
  const reactionPrompt = useReactionPrompt();
  const soloCombat = character.turn_state?.solo_combat_v1;
  const activeSoloCombat = Boolean(soloCombat && typeof soloCombat === 'object'
    && !Array.isArray(soloCombat)
    && (soloCombat as Record<string, unknown>).outcome === 'active');
  const lockReason = disabledReason ?? (character.current_encounter_id || activeSoloCombat
    ? 'Персонаж находится в бою: управляйте ходом и отдыхом на поле'
    : undefined);

  const passives = useMemo(() => collectPassiveMechanics(assembled, character.resolved_choices ?? {}), [assembled, character.resolved_choices]);
  const grantedItemMechanics = useMemo(() => {
    const cards = new Map(itemCards.map((card) => [card.id, card]));
    return collectItemMechanics(
      character.equipment ?? {},
      cards,
      character.turn_state,
      forgeToRuntimeState(character).inventory,
    );
  }, [character, itemCards]);
  const grantedRuntimeEffects = useMemo(() => forgeToRuntimeState(character).activeEffects, [character]);
  const loadedGrantedActions = useGrantedActions({
    assembled,
    characterLevel: character.level,
    resolvedChoices: character.resolved_choices,
    itemMechanics: grantedItemMechanics,
    activeEffects: grantedRuntimeEffects,
    disabled: providedGrantedActions !== undefined,
  });
  const grantedActions = providedGrantedActions ?? loadedGrantedActions;
  const actionUseRestPolicies = useMemo(
    () => collectSheetActionUseRestPolicies(assembled, itemCards, grantedActions),
    [assembled, itemCards, grantedActions],
  );
  const preparationChoices = useMemo(() => collectLongRestPreparationChoices({
    assembled,
    character,
  }), [assembled, character]);
  const slotRecoveryPolicies = useMemo(
    () => collectSheetSlotRecoveryPolicies(assembled),
    [assembled],
  );
  const spellSwapPolicies = useMemo(
    () => collectSheetPreparedSpellSwapPolicies({ assembled, character }),
    [assembled, character],
  );

  // Ресурсы класса + виртуальные пулы использований действий + пулы freeuse (ключ → per).
  const resourceRecharge = useMemo(
    () => ({
      ...buildResourceRecharge((assembled.klass?.resources ?? null) as Record<string, unknown> | null),
      ...actionUseRestPolicies.recharge,
      ...collectFreeuseRecharge(ruleState.freeuseSpells,{spells:assembled.spells,resources:character.max_resources ?? undefined}),
    }),
    [assembled.klass?.resources, assembled.spells, character.max_resources, actionUseRestPolicies.recharge, ruleState.freeuseSpells],
  );
  const resourceRecovery = useMemo(() => ({
    ...collectFreeuseRecovery(ruleState.freeuseSpells,{spells:assembled.spells,resources:character.max_resources ?? undefined}),
    ...buildResourceRecovery((assembled.klass?.resources ?? null) as Record<string, unknown> | null),
    ...actionUseRestPolicies.recovery,
  }), [assembled.klass?.resources, assembled.spells, character.max_resources, actionUseRestPolicies.recovery, ruleState.freeuseSpells]);

  const ctx = useMemo(
    () => ({
      ...buildCharacterContext(
        ruleState,
        { level: character.level, abilities: character.abilities ?? {} },
        [],
        assembled.klass,
      ),
      resourceRecharge,
      resourceRecovery,
    }),
    [
      ruleState,
      character.level,
      character.abilities,
      assembled.klass,
      resourceRecharge,
      resourceRecovery,
    ],
  );

  const runtime = useMemo(
    () => alignRuntimeHp(forgeToRuntimeState(character), ruleState.maxHP),
    [character, ruleState.maxHP],
  );
  const restCtx = useMemo(() => ({ ...ctx, selfId: character.id,
    passives: [...passives, ...grantedItemMechanics.map(entry => ({ ...entry.mechanics, id: entry.card.id, name: entry.card.name }))],
  }), [ctx, passives, grantedItemMechanics, character.id]);

  const commitRest = useCallback(async (pending: PendingRestCommit) => {
    let updated: ForgeCharacter;
    if (pending.kind === 'sheet') {
      const committed = await commitSheetRuntimeCommand({ request: pending.prepared.request,
        commit: () => commitPreparedSheetAtomicWorld({ commit: charactersV3Api.postRuntimeCommand }, pending.prepared),
        loadCurrent: charactersV3Api.get, viewingCharacterId: character.id, loadPersistedEvents: charactersV3Api.getEvents });
      updated = committed.characters[character.id];
      if (committed.persistedEvents) onPersistedEvents?.(committed.persistedEvents);
      lastRestGranted.current = pending.granted;
    } else {
      const result = await roguelikeApi.command(pending.runId, pending.revision, pending.restType, pending.payload, pending.commandId);
      const member = runCharacter(result, character.id);
      if (!member) throw Error('Сервер не вернул лист после отдыха');
      updated = member;
      onPersistedEvents?.(result.command_events ?? []);
      notifyRunUpdated();
    }
    writePendingRestCommit(character.id, null);
    setPendingRest(null);
    onUpdated(updated);
  }, [character.id, onUpdated, onPersistedEvents]);

  // Отдых открывает окно смены настройки на предметы; новый ход закрывает.
  // resetDeathSaves: отдых сбрасывает спасброски смерти (KB-037). Без этого персонаж, которого
  // подняли отдыхом из 0 HP, оставался с {failures:3, dead:true} в БД при полном current_hp —
  // и следующее падение убивало его с первого урона без единого броска. Сброс ТОЛЬКО на отдыхе:
  // на start/end хода спасброски обязаны сохраняться между ходами (бой при 0 HP).
  function persistPayload(
    state: RuntimeState,
    attunementUnlocked?: boolean,
    resetDeathSaves?: boolean,
    baseTurnState: Record<string, unknown> | null | undefined = character.turn_state,
  ) {
    return {
      ...(!Number.isSafeInteger(character.runtime_revision) ? {} : {
        expected_runtime_revision: Number(character.runtime_revision),
      }),
      current_hp: state.hp.current,
      max_hp: state.hp.max,
      resources: state.resources,
      max_resources: state.maxResources,
      active_effects: state.activeEffects,
      turn_state: writeRulesEngineRuntimeTurnState(baseTurnState, state, {
        ...(attunementUnlocked !== undefined ? { attunement_unlocked: attunementUnlocked } : {}),
        ...(resetDeathSaves ? { death_saves: emptyDeathSaves() } : {}),
      }),
    };
  }

  const apply = useCallback(async (
    next: RuntimeState,
    events: EngineEvent[],
    attunementUnlocked?: boolean,
    resetDeathSaves?: boolean,
    baseTurnState?: Record<string, unknown> | null,
    restType?: 'short_rest' | 'long_rest',
    masteryChoices?: Record<string, string[]>,
    restChoices?: {
      slotRecoverySelections?: Record<string, number[]>;
      spellSwapSelections?: Record<string, PreparedSpellSwapSelection>;
      spellPreparation?: Record<string, string[]>;
    },
  ) => {
    setBusy(true);
    setError(null);
    try {
      const runId = character.character_type === 'dungeon_crawl' ? activeRunId() : undefined;
      let updated: ForgeCharacter;
      if (runId && restType) {
        const run = await roguelikeApi.get(runId);
        const pending: PendingRestCommit = pendingRest ?? { kind: 'run', runId, revision: run.revision, restType, commandId: newSheetRuntimeCommandId(), payload: {
          actor_id:character.id,
          hit_die_rolls: restType === 'short_rest' ? hitDieRolls.current : [],
          ...(masteryChoices ? { mastery_choices: masteryChoices } : {}),
          ...(restChoices?.slotRecoverySelections ? { slot_recovery_selections: restChoices.slotRecoverySelections } : {}),
          ...(restChoices?.spellSwapSelections ? { spell_swap_selections: restChoices.spellSwapSelections } : {}),
          ...(restChoices?.spellPreparation ? { spell_preparation: restChoices.spellPreparation } : {}),
        } };
        writePendingRestCommit(character.id, pending); setPendingRest(pending);
        await commitRest(pending);
        return true;
      } else if (restType) {
        let pending = pendingRest;
        if (!pending) {
          const basicActions = await fetchBasicActions();
          const participant = await loadSheetCombatParticipant({ character, cards: new Map(), basicActions });
          const actor = participant.canonical.world.actors[character.id];
          const context = { ...actor.character, selfId: actor.id, passives: actor.passives, rng: () => Math.random() };
          const result = restType === 'short_rest' ? shortRest(actor.runtime, context) : longRest(actor.runtime, context);
          if (!result.restBenefitsDenied && restType === 'short_rest') {
            for (const roll of hitDieRolls.current) {
              const spent = spendHitDie(result.state, context, roll); result.state = spent.state; result.events.push(...spent.events);
            }
            const recovered = applySheetSlotRecoverySelections({ state: result.state, classLevels: context.classLevels,
              policies: slotRecoveryPolicies, selections: restChoices?.slotRecoverySelections ?? {} });
            result.state = recovered.state; result.events.push(...recovered.events);
          }
          if (!result.restBenefitsDenied) result.events.push(...events.filter(event => event.type === 'narrative'));
          pending = { kind: 'sheet', restType, granted: !result.restBenefitsDenied,
            prepared: prepareSheetRestCommit({ commandId: newSheetRuntimeCommandId(), participant, result, turnState: baseTurnState }) };
        }
        writePendingRestCommit(character.id, pending); setPendingRest(pending);
        await commitRest(pending);
        return true;
      } else {
        updated = await persistCharacterRuntime(character,
          persistPayload(next, attunementUnlocked, resetDeathSaves, baseTurnState), encounterApply, true);
      }
      for (const [resource, expected] of Object.entries(next.resources)) {
        if (updated.resources?.[resource] !== expected) {
          throw new Error(`Сервер не подтвердил обновление ресурса ${resource}`);
        }
      }
      onUpdated(updated);
      onEvents?.(events);
      return true;
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : 'Не удалось сохранить отдых');
      return false;
    } finally {
      setBusy(false);
    }
  }, [character, encounterApply, onUpdated, onEvents, pendingRest, slotRecoveryPolicies, commitRest]);

  const syncResources = useCallback(async (force = false) => {
    // Run resources are recalculated by the trusted worker, never by a sheet patch.
    if (character.character_type === 'dungeon_crawl') return;
    const patch = buildResourceRuntimePatch(
      character,
      ctx,
      assembled,
      force,
      ruleState.maxHP,
      ruleState.freeuseSpells,
      itemCards,
      grantedActions,
    );
    if (!patch) return;
    setBusy(true);
    try {
      const updated = await persistCharacterRuntime(character, patch, encounterApply);
      onUpdated(updated);
    } catch (e) {
      console.error(e);
    } finally {
      setBusy(false);
    }
  }, [character, ctx, assembled, encounterApply, onUpdated, ruleState.maxHP, ruleState.freeuseSpells, itemCards, grantedActions]);

  const itemResourceSignature = useMemo(
    () => itemCards.map((card) => card.id).sort().join('|'),
    [itemCards],
  );
  const grantedActionResourceSignature = useMemo(
    () => grantedActions.map(({ action }) => action.card_number || action.id).sort().join('|'),
    [grantedActions],
  );

  // Инвентарь загружается после самого листа. Повторяем синк один раз, когда
  // набор карточек предметов меняется; buildResourceRuntimePatch остаётся
  // идемпотентным и не пишет состояние, если все пулы уже актуальны.
  useEffect(() => {
    // A linked sheet's revision may already be pinned by an offer on the
    // board. Loading item/action declarations must never write to that sheet.
    if (!autoSyncResources || character.current_encounter_id) return;
    const signature = `${character.id}:${itemResourceSignature}:${grantedActionResourceSignature}`;
    if (syncAttemptedFor.current === signature) return;
    syncAttemptedFor.current = signature;
    syncResources();
  }, [autoSyncResources, character.id, character.current_encounter_id, itemResourceSignature, grantedActionResourceSignature, syncResources]);


  const resolveTurnReaction = async (state: RuntimeState, offer: ReactionOffer) => {
    if (!canPay(state, offer.cost).ok) return null;
    const decision = await reactionPrompt.request(offer, {
      describe: describeMechanicsLine(offer.mechanics),
    });
    if (decision.decision !== 'accept') return null;
    return executeAction(state, { ...offer.mechanics, name: offer.name }, {
      character: restCtx,
      passives,
      rng: () => Math.random(),
    });
  };

  const commitAtomicTurn = async (prepared: PreparedSheetAtomicWorldCommit) => {
    try {
      const committed = await commitSheetRuntimeCommand({
        request: prepared.request,
        commit: () => commitPreparedSheetAtomicWorld(
          { commit: charactersV3Api.postRuntimeCommand },
          prepared,
        ),
        loadCurrent: charactersV3Api.get,
        viewingCharacterId: character.id,
        loadPersistedEvents: charactersV3Api.getEvents,
      });
      const updated = committed.characters[character.id];
      if (!updated) throw new Error('Сервер не вернул состояние персонажа после нового хода');
      setPendingAtomicTurn(null);
      onUpdated(updated);
      if (committed.persistedEvents) onPersistedEvents?.(committed.persistedEvents);
      return true;
    } catch (cause) {
      console.error(cause);
      const message = cause instanceof Error ? cause.message : 'Не удалось сохранить новый ход';
      if (sheetCompanionRetryPolicy(cause) === 'retain_exact_retry') {
        setPendingAtomicTurn(prepared);
        setError(`${message}. Безопасный повтор сохранён.`);
      } else {
        setPendingAtomicTurn(null);
        setError(`${message}. Обновите лист перед повтором.`);
      }
      return false;
    }
  };

  const handleStartTurn = async () => {
    setBusy(true);
    setError(null);
    try {
      if (character.character_type === 'dungeon_crawl') {
        const runId = activeRunId(); if (!runId) throw new Error('Не найден активный забег');
        const run = await roguelikeApi.get(runId);
        const updated = await roguelikeApi.command(runId, run.revision, 'camp_turn',{actor_id:character.id});
        const member=runCharacter(updated,character.id);
        if (!member) throw new Error('Сервер не вернул лист после нового хода');
        onUpdated(member); notifyRunUpdated();
        if (updated.command_events?.length) onPersistedEvents?.(updated.command_events);
        return;
      }
      if (pendingAtomicTurn) {
        await commitAtomicTurn(pendingAtomicTurn);
        return;
      }
      const externalIds = persistedSourceTurnCharacterIds(character.turn_state, character.id);
      if (externalIds.length) {
        const [characters, basicActions] = await Promise.all([
          Promise.all([character.id, ...externalIds].map(charactersV3Api.get)),
          fetchBasicActions(),
        ]);
        const participants = await Promise.all(characters.map((selected) => (
          loadSheetCombatParticipant({ character: selected, basicActions, cards: new Map() })
        )));
        const source = participants.find((participant) => participant.character.id === character.id);
        if (!source) throw new Error('Не удалось загрузить источник нового хода');
        const prepared = await prepareSheetNextTurnAtomicCommit({
          commandId: newSheetRuntimeCommandId(),
          source,
          externalParticipants: participants.filter((participant) => participant !== source),
          endSource: (state) => resolveTurnBoundaryOffers(
            endTurn(state, restCtx, { advanceRoundDurations: false }),
            resolveTurnReaction,
          ),
          startSource: (state) => resolveTurnBoundaryOffers(
            startTurn(state, restCtx),
            resolveTurnReaction,
          ),
        });
        setPendingAtomicTurn(prepared);
        await commitAtomicTurn(prepared);
        return;
      }

      const endedBoundary = applySourceTurnBoundary(runtime, {
        sourceActorId: character.id,
        ownerActorId: character.id,
        boundary: 'end',
      });
      const ended = await resolveTurnBoundaryOffers(
        endTurn(endedBoundary.state, restCtx, { advanceRoundDurations: false }),
        resolveTurnReaction,
      );
      const startedBoundary = applySourceTurnBoundary(ended.state, {
        sourceActorId: character.id,
        ownerActorId: character.id,
        boundary: 'start',
      });
      const started = await resolveTurnBoundaryOffers(
        startTurn(startedBoundary.state, restCtx),
        resolveTurnReaction,
      );
      await apply(started.state, [
        ...endedBoundary.events,
        ...ended.events,
        ...startedBoundary.events,
        ...started.events,
      ], false);
    } catch (cause) {
      console.error(cause);
      setError(cause instanceof Error ? cause.message : 'Не удалось начать новый ход');
    } finally {
      setBusy(false);
    }
  };

  const handleShortRest = () => {
    hitDieRolls.current = [];
    const { state, events } = shortRest(runtime, restCtx, { preview: true });
    setShortRestSelections({});
    setShortRestSpellSwapSelections({});
    setShortRestError(null);
    setShortRestDraft({ state, events });
  };

  const handleSpendHitDie = async () => {
    if (!shortRestDraft) return;
    const sides = hitDieSides(ctx.hitDie);
    if (!sides) return;
    const decision = await diceDialog.request(
      [{ sides, label: 'Кость хитов', resultGroup: 'hit-die', modifier: ctx.abilityMods.con }],
      'Короткий отдых — кость хитов',
    );
    if (decision.mode === 'cancel') return;
    const rolled = decision.mode === 'manual'
      ? decision.values[0]
      : Math.floor(Math.random() * sides) + 1;
    hitDieRolls.current.push(rolled);
    setShortRestDraft((current) => {
      if (!current) return current;
      const result = spendHitDie(current.state, ctx, rolled);
      return { state: result.state, events: [...current.events, ...result.events] };
    });
  };

  const handleFinishShortRest = async () => {
    if (!shortRestDraft) return;
    try {
      const recovery = applySheetSlotRecoverySelections({
        state: shortRestDraft.state,
        classLevels: ctx.classLevels,
        policies: slotRecoveryPolicies,
        selections: shortRestSelections,
      });
      let turnState = character.turn_state;
      const spellSwapEvents: EngineEvent[] = [];
      for (const policy of spellSwapPolicies) {
        const result = applySheetPreparedSpellSwap({
          turnState,
          policy,
          selection: shortRestSpellSwapSelections[policy.declaration.decisionType] ?? {},
        });
        turnState = result.turnState;
        if (result.changed) {
          spellSwapEvents.push({
            type: 'narrative',
            text: `${policy.sourceName}: ${result.forgotten?.name} заменено на ${result.memorized?.name}`,
          });
        }
      }
      const ok = await apply(
        recovery.state,
        [...shortRestDraft.events, ...recovery.events, ...spellSwapEvents],
        true,
        true,
        turnState,
        'short_rest',
        undefined,
        {
          slotRecoverySelections: shortRestSelections,
          spellSwapSelections: shortRestSpellSwapSelections,
        },
      );
      if (ok) {
        setShortRestDraft(null);
        setShortRestSelections({});
        setShortRestSpellSwapSelections({});
        setShortRestError(null);
      }
    } catch (cause) {
      setShortRestError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const addRecoveryLevel = (decisionType: string, level: number) => {
    if (!shortRestDraft) return;
    const entry = slotRecoveryPolicies.find(({ policy }) => policy.decisionType === decisionType);
    if (!entry) return;
    const picker = slotRecoveryPickerState({
      state: shortRestDraft.state,
      classLevels: ctx.classLevels,
      policy: entry.policy,
    });
    setShortRestSelections((current) => {
      const selected = current[decisionType] ?? [];
      const occurrences = selected.filter((candidate) => candidate === level).length;
      if (occurrences >= (picker.recoverableByLevel[level] ?? 0)
        || selected.reduce((sum, candidate) => sum + candidate, 0) + level > picker.budget) {
        return current;
      }
      return { ...current, [decisionType]: [...selected, level] };
    });
    setShortRestError(null);
  };

  const removeRecoveryLevel = (decisionType: string, index: number) => {
    setShortRestSelections((current) => ({
      ...current,
      [decisionType]: (current[decisionType] ?? []).filter((_, row) => row !== index),
    }));
    setShortRestError(null);
  };

  const performLongRest = async (masteryChoices?: Record<string, string[]>) => {
    const picked = preparationChoices.length
      ? await choiceDialog.request(
        preparationChoices,
        'Долгий отдых — подготовка заклинаний',
      )
      : {};
    if (!picked) return;
    const turnState = preparationChoices.length
      ? writeSheetSpellPreparation(character.turn_state, picked)
      : character.turn_state;
    const { state, events } = longRest(runtime, restCtx, { preview: true });
    const ok = await apply(
      state,
      events,
      true,
      true,
      clearCombatContinuationsForRest(turnState),
      'long_rest',
      masteryChoices,
      { spellPreparation: picked },
    );
    if (ok) {
      setMasteryRestDraft(null);
      if (character.character_type !== 'dungeon_crawl' && lastRestGranted.current) onLongRestComplete?.();
    }
  };
  const handleLongRest = () => {
    if (character.character_type === 'dungeon_crawl' && masteryRestChoices.length) {
      const resolved = characterToDraft(character).resolvedChoices;
      setMasteryRestDraft(Object.fromEntries(masteryRestChoices.map((choice) => [choice.id, [...(resolved[choice.id] ?? [])]])));
    } else void performLongRest();
  };

  // KB-037: без сознания (0 HP) нельзя брать короткий/долгий отдых — персонаж умирает/стабилизируется,
  // а не отдыхает. Новый ход при 0 HP остаётся доступен — идут спасброски смерти.
  const unconscious = runtime.hp.current <= 0;
  const restTitle = (base: string) => (unconscious ? 'Недоступно при 0 HP — сначала стабилизируйтесь или получите лечение' : base);

  const cls = compact ? 'cs-top-rest' : 'sheet-runtime-actions';
  const hitDiceKey = hitDiceResourceKey(ctx.hitDie);
  const hitDiceAvailable = shortRestDraft && hitDiceKey
    ? shortRestDraft.state.resources[hitDiceKey] ?? 0
    : 0;
  const canSpendHitDie = !!shortRestDraft
    && hitDiceAvailable > 0
    && shortRestDraft.state.hp.current < shortRestDraft.state.hp.max;

  return (
    <>
    <div className={cls}>
      <button type="button" className={compact ? 'cs-top-rest-btn' : 'forge-btn ghost sheet-roll-btn'} disabled={busy || Boolean(pendingRest) || Boolean(lockReason)} aria-description={lockReason} onClick={() => { void handleStartTurn(); }}>
        <Swords size={14} /> {pendingAtomicTurn ? 'Повторить ход' : 'Новый ход'}
      </button>
      <button
        type="button"
        className={compact ? 'cs-top-rest-btn' : 'forge-btn ghost sheet-roll-btn'}
        disabled={busy || Boolean(pendingRest) || Boolean(pendingAtomicTurn) || unconscious || Boolean(lockReason)}
        onClick={handleShortRest}
        aria-description={lockReason ?? restTitle('Короткий отдых: добровольная трата костей хитов и заряды умений')}
      >
        <Sun size={14} /> Короткий отдых
      </button>
      <button
        type="button"
        className={compact ? 'cs-top-rest-btn' : 'forge-btn ghost sheet-roll-btn'}
        disabled={busy || Boolean(pendingRest) || Boolean(pendingAtomicTurn) || unconscious || Boolean(lockReason)}
        onClick={handleLongRest}
        aria-description={lockReason ?? restTitle('Долгий отдых')}
      >
        <Moon size={14} /> Долгий отдых
      </button>
    </div>
    {pendingRest && <button type="button" disabled={busy} onClick={async () => {
      setBusy(true); setError(null);
      try { await commitRest(pendingRest); setShortRestDraft(null); setMasteryRestDraft(null); }
      catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
      finally { setBusy(false); }
    }}>Повторить сохранённый отдых</button>}
    {error && <p className="issues" role="alert">{error}</p>}
    {masteryRestDraft && (
      <SheetWeaponMasteryDialog choices={masteryRestChoices} resolved={masteryRestDraft}
        character={character} equipCards={new Map(itemCards.map((card) => [card.id, card]))}
        busy={busy} error={masteryRestError ?? error}
        hint="Долгий отдых: можно заменить один вид оружия или оставить выбор прежним. Будет потрачен 1 припас."
        onChange={(id, values) => setMasteryRestDraft((current) => ({ ...current, [id]: values }))}
        onClose={() => { if (!busy) setMasteryRestDraft(null); }}
        onConfirm={() => { void performLongRest(masteryRestDraft); }}
        confirmLabel="Завершить долгий отдых" confirmDisabled={!!masteryRestError}
      />
    )}
    {shortRestDraft && (
      <div className="dice-dialog-backdrop" onClick={() => !busy && setShortRestDraft(null)}>
        <div className="dice-dialog-wrap" onClick={(event) => event.stopPropagation()}>
          <div className="dice-dialog" role="dialog" aria-label="Короткий отдых">
            <div className="dice-dialog-title">Короткий отдых</div>
            <div className="dice-dialog-summary">
              HP: <b>{shortRestDraft.state.hp.current}/{shortRestDraft.state.hp.max}</b>
              {' · '}Кости хитов {ctx.hitDie ?? '—'}: <b>{hitDiceAvailable}</b>
            </div>
            <p className="dice-dialog-note">
              После каждого броска вы решаете, тратить ли ещё одну кость. К каждому броску
              добавляется модификатор Телосложения (минимум 1 HP).
            </p>
            {slotRecoveryPolicies.map(({ actionId, name, policy }) => {
              const picker = slotRecoveryPickerState({
                state: shortRestDraft.state,
                classLevels: ctx.classLevels,
                policy,
              });
              const selected = shortRestSelections[policy.decisionType] ?? [];
              const spentBudget = selected.reduce((sum, level) => sum + level, 0);
              return (
                <div className="choice-box" key={actionId}>
                  <div className="choice-title">{name}</div>
                  <div className="choice-count">
                    Бюджет уровней ячеек: {spentBudget} из {picker.budget}
                  </div>
                  <div className="chips">
                    {Object.entries(picker.recoverableByLevel).map(([rawLevel, count]) => {
                      const level = Number(rawLevel);
                      const used = selected.filter((candidate) => candidate === level).length;
                      return (
                        <button
                          type="button"
                          className="chip"
                          key={level}
                          disabled={!picker.available || used >= count || spentBudget + level > picker.budget}
                          onClick={() => addRecoveryLevel(policy.decisionType, level)}
                        >
                          Ячейка {level} ур. · доступно {count - used}
                        </button>
                      );
                    })}
                    {!picker.available && (
                      <span className="ec-sub">Нет доступного заряда или потраченных подходящих ячеек.</span>
                    )}
                  </div>
                  {selected.length > 0 && (
                    <div className="chips">
                      {selected.map((level, index) => (
                        <button
                          type="button"
                          className="chip on"
                          key={`${level}:${index}`}
                          onClick={() => removeRecoveryLevel(policy.decisionType, index)}
                        >
                          Восстановить {level} ур. ×
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            {spellSwapPolicies.map((policy) => {
              const selection = shortRestSpellSwapSelections[policy.declaration.decisionType] ?? {};
              const update = (patch: PreparedSpellSwapSelection) => {
                setShortRestSpellSwapSelections((current) => ({
                  ...current,
                  [policy.declaration.decisionType]: {
                    ...(current[policy.declaration.decisionType] ?? {}),
                    ...patch,
                  },
                }));
                setShortRestError(null);
              };
              return (
                <div className="choice-box" key={policy.sourceEffectId}>
                  <div className="choice-title">{policy.sourceName}</div>
                  <p className="dice-dialog-note">
                    Необязательно: замените одно подготовленное заклинание Волшебника
                    на другое заклинание из своей книги, для которого у вас есть ячейка.
                  </p>
                  {policy.replacements.length > 0 ? (
                    <>
                      <label>
                        Заменить
                        <select
                          className="forge-select"
                          aria-label={`${policy.sourceName}: заменить подготовленное заклинание`}
                          value={selection.forgetReference ?? ''}
                          onChange={(event) => update({ forgetReference: event.target.value || undefined })}
                        >
                          <option value="">Не заменять</option>
                          {policy.current.map((option) => (
                            <option value={option.reference} key={option.reference}>
                              {option.name} · {option.level} ур.
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Подготовить
                        <select
                          className="forge-select"
                          aria-label={`${policy.sourceName}: подготовить новое заклинание`}
                          value={selection.memorizeReference ?? ''}
                          onChange={(event) => update({ memorizeReference: event.target.value || undefined })}
                        >
                          <option value="">Не выбрано</option>
                          {policy.replacements.map((option) => (
                            <option value={option.reference} key={option.reference}>
                              {option.name} · {option.level} ур.
                            </option>
                          ))}
                        </select>
                      </label>
                      {(selection.forgetReference || selection.memorizeReference) && (
                        <button
                          type="button"
                          className="chip"
                          onClick={() => setShortRestSpellSwapSelections((current) => ({
                            ...current,
                            [policy.declaration.decisionType]: {},
                          }))}
                        >
                          Отменить замену
                        </button>
                      )}
                    </>
                  ) : (
                    <p className="dice-dialog-note">
                      Все заклинания из книги уже подготовлены — замена не требуется.
                    </p>
                  )}
                </div>
              );
            })}
            {shortRestError && <p className="dice-dialog-note" role="alert">{shortRestError}</p>}
            <div className="dice-dialog-actions">
              <button type="button" className="dice-dialog-btn primary" disabled={busy || !canSpendHitDie} onClick={() => void handleSpendHitDie()}>
                Потратить 1 кость
              </button>
              <button type="button" className="dice-dialog-btn" disabled={busy} onClick={() => void handleFinishShortRest()}>
                Завершить отдых
              </button>
              <button type="button" className="dice-dialog-btn ghost" disabled={busy} onClick={() => setShortRestDraft(null)}>
                Отмена
              </button>
            </div>
          </div>
        </div>
      </div>
    )}
    </>
  );
}
