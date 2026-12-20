import { newRequestId } from '../api/requestId';
import SheetFeatureSections from '../components/SheetFeatureSections';
import { withoutLegacyRunSuffix } from '../character/familiarLabels';
import HealingPulse from '../audio/HealingPulse';
import SheetTogglePassives from '../components/SheetTogglePassives';
import { useContext, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import OrderedSheetBlocks from '../components/sheet-actions/OrderedSheetBlocks';
import { SheetPreferencesContext } from '../components/sheet-actions/sheetPreferences';
import type { AssembledCharacter } from '../character/assemble';
import { useGrantedActions } from '../character/grantedActions';
import type { CharacterRuleState } from '../character/rules/types';
import type { CharacterDraft, ForgeCharacter } from '../character/types';
import { ABILITY_LABEL_RU } from '../character/types';
import type { CharacterContext, EngineEvent, RuntimeState, ValueBreakdown } from '../mvp/contracts';
import { breakdownValue } from '../engine/breakdown';
import { plannedD20BonusDice, plannedValuesRng, type PlannedDie } from '../engine/dicePlan';
import { rollEvent } from '../engine/events';
import { collectRollModifiers } from '../engine/modifiers';
import { rollD20 } from '../engine/roll';
import { finalizeSheetD20Roll } from '../character/sheetD20Roll';
import {influencedSheetRoll} from '../character/influencedSheetRoll';
import {readAttunedIds} from '../character/attunement';
import { useDiceDialog } from '../contexts/DiceDialogContext';
import {activeRunId} from '../roguelike/navigation';
import {commitSheetRuntimeCommand} from '../character/sheetRuntimeCommand';
import {sheetCompanionRetryPolicy} from '../character/sheetCompanionInteraction';
import { useChoiceDialog } from '../contexts/ChoiceDialogContext';
import {availableCheckManeuvers, checkManeuverChoice, prepareCheckManeuver, prepareSheetCheckCommit} from '../character/checkManeuvers';
import { getSkillGrantSource, grantReason } from '../character/rules/resolveCharacterRules';
import { type Card, type Spell } from '../types';
import { useSiteSettings } from '../settings';
import { mergeResources, resourceLabel } from '../utils/resourcePresentation';
import { actionUsesKey } from '../engine/actionUses';
import ForgeAbilityDisplay from '../components/forge/ForgeAbilityDisplay';
import ForgeSpellIconGrid from '../components/forge/ForgeSpellIconGrid';
import ValueBreakdownTip from '../components/ValueBreakdownTip';
import ValueBreakdownPanel from '../components/ValueBreakdownPanel';
import CollapsibleSection from '../components/CollapsibleSection';
import SheetActionsPanel from '../components/SheetActionsPanel';
import SheetConditionsPanel from '../components/SheetConditionsPanel';
import SheetEquipmentPanel from '../components/SheetEquipmentPanel';
import SheetInPlayController from '../components/SheetInPlayController';
import type { PendingChoice } from '../mechanics/collectChoices';
import type { EffectiveSense } from '../rules-core/dwarfTraits';
import SheetHpDialog from '../components/SheetHpDialog';
import SheetRestButtons from '../components/SheetRestButtons';
import EffectiveSenseValue from '../components/EffectiveSenseValue';
import type { EncounterApply } from '../battle/encountersApi';
import { charactersV3Api, type CharacterEventRow } from '../character/api';
import { writeRulesEngineRuntimeTurnState } from '../character/runtime';
import { persistCharacterRuntime } from '../character/runtimePersistence';
import type { SheetAtomicRetryEnvelope } from '../character/sheetAtomicRetry';
import CharacterSheetFirstColumn, { CHARACTER_SENSE_LABELS } from '../components/CharacterSheetFirstColumn';
import ActiveEffectCard from '../components/ActiveEffectCard';
import { groupActiveEffectsForDisplay } from '../engine/effects';
import './CharacterSheet.css';

const fmtMod = (n: number) => (n >= 0 ? `+${n}` : String(n));
// D3: локализация особых чувств и небазовых режимов перемещения.
const SPEED_MODE_LABEL: Record<string, string> = {
  fly: 'Полёт', swim: 'Плавание', climb: 'Лазание', burrow: 'Копание',
};
const READ_ONLY_RESOURCE_LABEL: Record<string, string> = {
  action: 'Действие',
  bonus_action: 'Бонусное действие',
  reaction: 'Реакция',
  heroic_inspiration: 'Героическое вдохновение',
  action_surge_action: 'Дополнительное действие Всплеска',
};
const readOnlyResourceLabel = (key: string) => READ_ONLY_RESOURCE_LABEL[key]
  ?? (/^hit_dice_d(\d+)$/.test(key) ? `Кости хитов (к${key.slice('hit_dice_d'.length)})`
    : resourceLabel(mergeResources([]), key));
const originLabel = (kind: string) => {
  switch (kind) {
    case 'race': return 'Вид';
    case 'class': return 'Класс';
    case 'feat': return 'Черта';
    case 'background': return 'Предыстория';
    default: return 'Способность';
  }
};

interface CharacterSheetProps {
  character: ForgeCharacter;
  assembled: AssembledCharacter;
  ruleState: CharacterRuleState;
  effectiveSenses: readonly EffectiveSense[];
  draft: CharacterDraft;
  sheetCtx: CharacterContext | null;
  runtimeState: RuntimeState | null;
  passives: Record<string, unknown>[];
  equipCards: Map<string, Card>;
  acBreakdown: ValueBreakdown | null;
  maxHpBreakdown: ValueBreakdown | null;
  initBreakdown: ValueBreakdown | null;
  speedBreakdown: ValueBreakdown | null;
  spellsByLevel: [number, Spell[]][];
  lineageName: string | null;
  inPlayChoices: PendingChoice[];
  onUpdated: (c: ForgeCharacter) => void;
  onEvents: (events: EngineEvent[]) => void;
  onPersistedEvents: (rows: CharacterEventRow[]) => void;
  pendingAtomicRetry: SheetAtomicRetryEnvelope | null;
  onPendingAtomicRetryChange: (retry: SheetAtomicRetryEnvelope | null) => void;
  readOnly: boolean;
  encounterApply?: EncounterApply;
  combatActive?: boolean;
  sheetActionDisabledReason?: string;
  onRollInitiative?: () => void;
  rollingInitiative?: boolean;
}

const CharacterSheet = ({
  character, assembled, ruleState, effectiveSenses, draft, sheetCtx, runtimeState, passives, equipCards,
  acBreakdown, maxHpBreakdown, initBreakdown, speedBreakdown,
  lineageName, inPlayChoices, onUpdated, onEvents, onPersistedEvents,
  pendingAtomicRetry, onPendingAtomicRetryChange, readOnly, encounterApply,
  combatActive, sheetActionDisabledReason, onRollInitiative, rollingInitiative,
}: CharacterSheetProps) => {
  const learnedActions = useGrantedActions({ assembled, characterLevel: character.level,
    resolvedChoices: draft.resolvedChoices, activeEffects: runtimeState?.activeEffects });
  const abilityActions = [
    ...assembled.actions.map(({ action, origin }) => ({ action,
      sourceLabel: `${originLabel(origin.kind)} · ${origin.name}` })),
    ...learnedActions.filter(({ action }) => !assembled.actions.some(entry => entry.action.id === action.id)),
  ];
  const resourceNames = new Map([
    ...abilityActions.map(({ action }) => [actionUsesKey(action.card_number || action.id, action.mechanics), action.name] as const),
    ...assembled.effects.map(({ effect }) => [actionUsesKey(effect.card_number || effect.id, effect.mechanics), effect.name] as const),
  ]);
  const [hpOpen, setHpOpen] = useState(false);
  const [longRestOpen, setLongRestOpen] = useState(false);
  // E4/E5: единый «КД/Спас цели» на обе панели листа (Действия + Заклинания).
  const [targetAc, setTargetAc] = useState<number | null>(10);
  const [targetSaveMod, setTargetSaveMod] = useState<number | null>(0);
  const [targetCharacterId, setTargetCharacterId] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [restBusy, setRestBusy] = useState(false);
  const { entityDisplay } = useSiteSettings();
  const preferences = useContext(SheetPreferencesContext);
  const layout = readOnly ? undefined : preferences?.layout;
  const columnWidths: Record<string, string> = { stats: '268px', controls: 'minmax(360px, 1.3fr)', gear: 'minmax(300px, 1fr)' };
  const diceDialog = useDiceDialog();
  const checkChoiceDialog = useChoiceDialog();
  const checkBusyRef = useRef(false);
  const [checkBusy, setCheckBusy] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);

  const uploadAvatar = async (file?: File) => {
    if (!file || readOnly) return;
    setAvatarBusy(true);
    setAvatarError(null);
    try {
      const avatarUrl = await charactersV3Api.uploadAvatar(character.id, file);
      onUpdated({ ...character, avatar_url: avatarUrl });
    } catch (reason) {
      setAvatarError(reason instanceof Error ? reason.message : 'Не удалось загрузить токен');
    } finally {
      setAvatarBusy(false);
      if (avatarInputRef.current) avatarInputRef.current.value = '';
    }
  };

  // Клик по спасброску/навыку — бросок к20 в журнал (учёт активных эффектов).
  const rollCheck = async (
    label: string,
    breakdown: ValueBreakdown,
    rollKind: 'saving_throw' | 'ability_check' | 'initiative',
    filter?: Record<string, unknown>,
  ) => {
    if (readOnly || pendingAtomicRetry || checkBusyRef.current || actionBusy || restBusy || (combatActive && character.character_type === 'dungeon_crawl')) return;
    checkBusyRef.current = true;
    setCheckBusy(true); setCheckError(null);
    try {
      let checkState = runtimeState;
      const preparationEvents: EngineEvent[] = [];
      if (checkState && sheetCtx) {
        const ownedActions = abilityActions.map(entry => entry.action);
        const options = availableCheckManeuvers(ownedActions, checkState, rollKind, filter ?? {});
        if (options.length) {
          const selection = await checkChoiceDialog.request([checkManeuverChoice(options, label)], label);
          if (!selection) return;
          const selectedId = selection.check_maneuver?.[0];
          if (selectedId !== 'none') {
            const chosen = options.find(action => action.id === selectedId);
            if (!chosen) throw Error('Выберите приём или бросок без приёма.');
            const prepared = prepareCheckManeuver(chosen, ownedActions, checkState, sheetCtx, filter ?? {}, character.id, rollKind);
            checkState = prepared.state;
            preparationEvents.push(...prepared.events);
          }
        }
      }
      const parts = breakdown.parts;
      // C14: числовые модификаторы эффектов УЖЕ входят в parts (breakdownSave/Skill добавляют
      // effectModifiers). collected нужен только для advantage — его модификаторы НЕ подмешиваем,
      // иначе литеральные бонусы задваивались бы (parts + collected).
      const collected = checkState
        ? collectRollModifiers(checkState, passives, { roll: rollKind, ...(filter ? { filter } : {}) })
        : { advantage: 'none' as const, modifiers: [], rules: [] as Record<string, unknown>[] };
      const plan: PlannedDie[] = Array.from(
        { length: collected.advantage === 'none' ? 1 : 2 },
        (_, index) => ({
          sides: 20,
          label,
          resultGroup: 'check',
          advantage: collected.advantage,
          ...(index === 0 ? { modifier: parts.reduce((sum, part) => sum + part.value, 0) } : {}),
        }),
      );
      plan.push(...plannedD20BonusDice(collected.rules, label, 'check'));
      const inspired = influencedSheetRoll(rollKind === 'saving_throw' ? 'save' : 'check',
        {advantage: collected.advantage, hasAdvantage: 'hasAdvantage' in collected ? collected.hasAdvantage : false, hasDisadvantage: 'hasDisadvantage' in collected ? collected.hasDisadvantage : false, modifiers: [...parts], rules: collected.rules}, checkState, passives, Math.random,
        {ability:typeof filter?.ability === 'string' ? filter.ability : undefined,skill:typeof filter?.skill === 'string' ? filter.skill : undefined,character:sheetCtx ? {...sheetCtx,knownCards:[...equipCards.values()],attunedIds:readAttunedIds(character.turn_state)} : undefined});
      const decision = await diceDialog.request(
        plan,
        label,
        <ValueBreakdownPanel breakdown={breakdown} label={label} />,
        {compactCheck: inspired.request},
      );
      if (decision.mode === 'cancel') return;
      const rng = decision.mode === 'manual'
        ? plannedValuesRng(plan, decision.values)
        : () => Math.random();
      const roll = (decision.mode === 'manual' ? decision.roll : undefined) ?? rollD20({
        advantage: collected.advantage,
        modifiers: [...parts],
        rng,
        rules: collected.rules,
      });
      const rollEvents: EngineEvent[] = [...preparationEvents, rollEvent(label, roll)];
      if (checkState) {
        const paid = inspired.finalize(checkState);
        const finalized = finalizeSheetD20Roll(paid.state, rollKind, filter);
        rollEvents.push(...paid.events, ...finalized.events);
        if (!character.current_encounter_id) {
          const prepared = prepareSheetCheckCommit({character, state: finalized.state, events: rollEvents,
            commandId: newRequestId(), runId: character.character_type === 'dungeon_crawl' ? activeRunId() : undefined,
            rulesContent: {rollKind, filter, parts, rules: collected.rules, passives}});
          try {
            const committed = await commitSheetRuntimeCommand({request: prepared.request,
              commit: () => charactersV3Api.postRuntimeCommand(prepared.request), loadCurrent: charactersV3Api.get,
              viewingCharacterId: character.id, loadPersistedEvents: charactersV3Api.getEvents});
            onPendingAtomicRetryChange(null);
            onUpdated(committed.characters[character.id]);
            if (committed.persistedEvents) onPersistedEvents(committed.persistedEvents);
          } catch (reason) {
            if (sheetCompanionRetryPolicy(reason) === 'retain_exact_retry') {
              onPendingAtomicRetryChange({characterId: character.id, kind: 'check', prepared});
            } else {
              onUpdated(await charactersV3Api.get(character.id));
            }
            throw reason;
          }
          return;
        }
        if (finalized.state !== runtimeState) {
          const updated = await persistCharacterRuntime(character, {
            resources: finalized.state.resources,
            active_effects: finalized.state.activeEffects,
            turn_state: writeRulesEngineRuntimeTurnState(character.turn_state, finalized.state),
          }, encounterApply, true);
          onUpdated(updated);
        }
      }
      onEvents(rollEvents);
    } catch (reason) {
      setCheckError(reason instanceof Error ? reason.message : 'Не удалось сохранить проверку.');
    } finally {
      checkBusyRef.current = false; setCheckBusy(false);
    }
  };

  const scores = ruleState.abilities; // D3: с учётом grant_ability_score (ASI/раса), не «сырые» из драфта
  const pb = ruleState.proficiencyBonus;
  const saves = ruleState.proficiencies.savingThrows;
  const skills = ruleState.proficiencies.skills;
  const maxHP = maxHpBreakdown?.value ?? ruleState.maxHP;
  const currentHP = character.current_hp ?? maxHP;
  const tempHP = runtimeState?.hp.temp ?? 0;
  const ac = acBreakdown?.value ?? ruleState.armorClass;
  const initiative = initBreakdown?.value ?? ruleState.initiativeBonus;
  const speed = speedBreakdown?.value ?? ruleState.speed;
  const spellcasting = ruleState.spellcasting;
  const coordinatedSheetActionDisabledReason = sheetActionDisabledReason
    ?? (checkBusy ? 'Выполняется проверка навыка' : restBusy ? 'Сохраняется новый ход или отдых' : undefined);
  const passivePerceptionBd = sheetCtx && runtimeState
    ? breakdownValue('passive_perception', sheetCtx, runtimeState, passives)
    : null;
  const spellAttackBd = spellcasting && sheetCtx && runtimeState
    ? breakdownValue('spell_attack', sheetCtx, runtimeState, passives)
    : null;
  const spellDcBd = spellcasting && sheetCtx && runtimeState
    ? breakdownValue('spell_dc', sheetCtx, runtimeState, passives)
    : null;
  const hpPct = maxHP > 0 ? Math.max(0, Math.min(100, (currentHP / maxHP) * 100)) : 0;

  const classLine = (assembled.classes ?? (assembled.klass ? [assembled.klass] : []))
    .map((klass) => `${klass.name} ${draft.classLevels?.[klass.id] ?? (klass.id === draft.classId ? draft.level : 0)}`)
    .filter((label) => !label.endsWith(' 0'))
    .join(' / ');
  const subLine = [
    assembled.race?.name, lineageName,
    classLine || null,
    assembled.background?.name,
  ].filter(Boolean).join(' · ');

  const pill = (label: string, value: ReactNode, bd?: ValueBreakdown | null) => (
    <div className="cs-pill">
      <span className="cs-pill-l">{label}</span>
      {bd ? (
        <ValueBreakdownTip breakdown={bd} label={label}><span className="cs-pill-v">{value}</span></ValueBreakdownTip>
      ) : (
        <span className="cs-pill-v">{value}</span>
      )}
    </div>
  );

  return (
    <div className="csheet">
      <div className="csheet-top">
        <div className="cs-ident">
          <button type="button" className="cs-portrait cs-portrait-btn" disabled={readOnly || avatarBusy} onClick={() => avatarInputRef.current?.click()} aria-label="Загрузить токен персонажа" aria-description={readOnly ? 'Лист открыт только для чтения' : undefined}>
            {character.avatar_url
              ? <img src={character.avatar_url} alt="" onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />
              : <span>{(character.name || '?').slice(0, 1)}</span>}
          </button>
          <input ref={avatarInputRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(event) => void uploadAvatar(event.target.files?.[0])} />
          <div className="cs-ident-txt">
            <div className="cs-name">{(character.character_type === 'dungeon_crawl' ? withoutLegacyRunSuffix(character.name) : character.name) || 'Без имени'}</div>
            <div className="cs-sub">{subLine || '—'}</div>
          </div>
        </div>

        {!readOnly && (
          <SheetRestButtons
            character={character}
            assembled={assembled}
            ruleState={ruleState}
            itemCards={[...equipCards.values()]}
            onUpdated={onUpdated}
            onEvents={onEvents}
            onPersistedEvents={onPersistedEvents}
            compact
            onLongRestComplete={() => setLongRestOpen(true)}
            encounterApply={encounterApply}
            disabledReason={combatActive
              ? 'Персонаж находится в бою: управляйте ходом и отдыхом на поле'
              : (actionBusy || checkBusy) ? 'Сохраняется результат действия' : undefined}
            onBusyChange={setRestBusy}
          />
        )}

        <div className="cs-vitals">
          <div className="cs-ac">
            <div className="cs-ac-inner">
              <ValueBreakdownTip breakdown={acBreakdown ?? { value: ac, parts: [] }} label="КД">
                <span className="cs-ac-v">{ac}</span>
              </ValueBreakdownTip>
              <span className="cs-ac-l">КД</span>
            </div>
          </div>
          <button type="button" className="cs-hp cs-hp-btn" disabled={readOnly} onClick={() => setHpOpen(true)} aria-description={readOnly ? 'Лист открыт только для чтения' : 'Управление хитами'}>
            <HealingPulse id={character.id} hp={currentHP}/>
            <div className="cs-hp-top">
              <span className="cs-hp-cur">{currentHP}</span>
              <span className="cs-hp-max">/ {maxHP}</span>
              {tempHP > 0 && <span className="cs-hp-tmp">+{tempHP}</span>}
              <span className="cs-hp-l">хиты</span>
            </div>
            <div className="cs-hp-bar"><i style={{ width: `${hpPct}%` }} /></div>
          </button>
          {pill('Иниц', fmtMod(initiative), initBreakdown)}
          {pill('Скор', `${speed}`, speedBreakdown)}
          {Object.entries(ruleState.speeds).map(([mode, v]) => pill(SPEED_MODE_LABEL[mode] ?? mode, `${v}`))}
          {pill('БМ', fmtMod(pb))}
          {spellcasting && pill('СЛ закл.', spellcasting.saveDC, spellDcBd)}
          {spellcasting && pill('Атака закл.', fmtMod(spellcasting.attack), spellAttackBd)}
        </div>
      </div>
      {checkError && <p className="issues" role="alert">{checkError}</p>}
      {avatarError && <p className="issues cs-avatar-error" role="alert">{avatarError}</p>}

      <div className="csheet-cols" style={layout ? {
        '--sheet-columns': layout.columns.map(key => columnWidths[key]).join(' '),
      } as CSSProperties : undefined}>
        <OrderedSheetBlocks order={layout?.columns}>
        {/* ЛЕВАЯ: характеристики, навыки, чувства */}
        <CharacterSheetFirstColumn
          key="stats"
          sectionOrder={layout?.stats}
          abilities={scores}
          abilityMods={ruleState.abilityMods}
          savingThrowProficiencies={saves}
          savingThrowBonuses={ruleState.savingThrowBonuses}
          skillProficiencies={skills}
          skillExpertise={ruleState.expertise.skills}
          skillBonuses={ruleState.skillBonuses}
          proficiencyBonus={pb}
          passivePerception={passivePerceptionBd
            ? <ValueBreakdownTip breakdown={passivePerceptionBd} label="Пассивное восприятие"><span>{passivePerceptionBd.value}</span></ValueBreakdownTip>
            : ruleState.passivePerception}
          senses={effectiveSenses.map((sense) => ({
            key: sense.sense,
            label: CHARACTER_SENSE_LABELS[sense.sense] ?? sense.sense,
            value: <EffectiveSenseValue sense={sense} />,
          }))}
          conditions={readOnly
            ? runtimeState?.activeEffects.length
              ? <div className="cs-active-effects">{groupActiveEffectsForDisplay(runtimeState.activeEffects)
                .map((group) => <ActiveEffectCard key={group.key} group={group} />)}</div>
              : <p className="cs-hook-note">Активных состояний и эффектов нет.</p>
            : <SheetConditionsPanel character={character} onUpdated={onUpdated} onEvents={onEvents} passives={passives} embedded encounterApply={encounterApply} />}
          breakdownFor={sheetCtx && runtimeState
            ? (key) => breakdownValue(key, sheetCtx, runtimeState, passives)
            : undefined}
          skillSourceReason={(skillId) => {
            const grant = getSkillGrantSource(ruleState, skillId);
            return grant ? grantReason(grant) : undefined;
          }}
          onRollSave={readOnly ? undefined : (ability, breakdown) => { void rollCheck(
            `Спасбросок (${ABILITY_LABEL_RU[ability]})`, breakdown, 'saving_throw', { ability },
          ); }}
          onRollSkill={readOnly ? undefined : (skillId, label, _ability, breakdown) => { void rollCheck(
            `Проверка (${label})`, breakdown, 'ability_check', { skill: skillId, ability: _ability },
          ); }}
          initiative={!readOnly && onRollInitiative
            ? {
                value: initiative,
                rolling: rollingInitiative || checkBusy,
                onRoll: () => { void rollCheck('Инициатива', initBreakdown ?? {value: initiative, parts: [{value: initiative, source: 'инициатива'}]}, 'initiative'); },
                breakdown: initBreakdown,
              }
            : undefined}
        />

        {/* ЦЕНТР: действия и заклинания — игрок обращается к ним чаще всего, потому в центре. */}
        <div key="controls" className="csheet-col csheet-col--ctrl">
          {readOnly && (
            <CollapsibleSection title="Ресурсы">
              {runtimeState && Object.keys(runtimeState.maxResources).length ? (
                <div className="cs-kv-list">
                  {Object.entries(runtimeState.maxResources).map(([key, maximum]) => (
                    <div key={key} className="cs-kv">
                      <span>{resourceNames.get(key) ?? readOnlyResourceLabel(key)}</span>
                      <b>{runtimeState.resources[key] ?? 0}/{maximum}</b>
                    </div>
                  ))}
                </div>
              ) : <p className="cs-hook-note">Отслеживаемых ресурсов нет.</p>}
            </CollapsibleSection>
          )}
          <OrderedSheetBlocks order={layout?.controls}>
          <CollapsibleSection key="actions" title="Действия">
            {readOnly ? (
              abilityActions.length ? (
                <ForgeAbilityDisplay mode={entityDisplay.actions} linesClassName="cs-lines"
                  entries={abilityActions.map(({ action, sourceLabel }) => ({ key: action.id,
                    name: action.name, imageUrl: action.image_url, sourceLabel, action }))} />
              ) : <p className="cs-hook-note">Действия не указаны.</p>
            ) : <SheetActionsPanel
              character={character}
              assembled={assembled}
              ruleState={ruleState}
              equipCards={equipCards}
              maxHp={maxHP}
              onUpdated={onUpdated}
              onEvents={onEvents}
              onPersistedEvents={onPersistedEvents}
              pendingAtomicRetry={pendingAtomicRetry}
              onPendingAtomicRetryChange={onPendingAtomicRetryChange}
              embedded
              targetAc={targetAc}
              onTargetAcChange={setTargetAc}
              targetSaveMod={targetSaveMod}
              onTargetSaveModChange={setTargetSaveMod}
              targetCharacterId={targetCharacterId}
              onTargetCharacterChange={setTargetCharacterId}
              encounterId={character.current_encounter_id ?? undefined}
              encounterApply={encounterApply}
              disabledReason={coordinatedSheetActionDisabledReason}
              onBusyChange={setActionBusy}
            />}
          </CollapsibleSection>

          {assembled.spells.length > 0 && (
            <CollapsibleSection key="spells" title="Заклинания">
              {/* Заклинания = 1:1 с блоком «Действия»: тот же SheetActionsPanel/
                  SheetActionLine (одна модель отображения строк и иконок), только
                  сгруппировано по кругам. Общий targetAc — поле не дублируется. */}
              {readOnly ? (
                <ForgeSpellIconGrid spells={assembled.spells} />
              ) : <SheetActionsPanel
                character={character}
                assembled={assembled}
                ruleState={ruleState}
                equipCards={equipCards}
                onUpdated={onUpdated}
                onEvents={onEvents}
                onPersistedEvents={onPersistedEvents}
                pendingAtomicRetry={pendingAtomicRetry}
                onPendingAtomicRetryChange={onPendingAtomicRetryChange}
                showAtomicRetryControl={false}
                embedded
                spellsOnly
                targetAc={targetAc}
                onTargetAcChange={setTargetAc}
                targetSaveMod={targetSaveMod}
                onTargetSaveModChange={setTargetSaveMod}
                targetCharacterId={targetCharacterId}
                onTargetCharacterChange={setTargetCharacterId}
                encounterId={character.current_encounter_id ?? undefined}
                encounterApply={encounterApply}
                disabledReason={coordinatedSheetActionDisabledReason}
                onBusyChange={setActionBusy}
              />}
            </CollapsibleSection>
          )}
          </OrderedSheetBlocks>
        </div>

        {/* ПРАВАЯ: инвентарь, черты и способности */}
        <div key="gear" className="csheet-col">
          <OrderedSheetBlocks order={layout?.gear}>
          <CollapsibleSection key="inventory" title="Инвентарь и экипировка">
            <SheetEquipmentPanel
              character={character}
              ruleState={ruleState}
              onUpdated={onUpdated}
              readOnly={readOnly}
              embedded
              passives={passives}
              encounterApply={encounterApply}
            />
          </CollapsibleSection>

          <CollapsibleSection key="features" title="Черты и способности">
            <SheetFeatureSections assembled={assembled}/>
            <SheetTogglePassives character={character} assembled={assembled} ruleState={ruleState} runtime={runtimeState} characterContext={sheetCtx} passives={passives} cards={equipCards} readOnly={readOnly}/>
          </CollapsibleSection>
          </OrderedSheetBlocks>
        </div>
        </OrderedSheetBlocks>
      </div>

      {!readOnly && <SheetInPlayController
        character={character}
        draft={draft}
        assembled={assembled}
        ruleState={ruleState}
        choices={inPlayChoices}
        resolved={draft.resolvedChoices}
        conflicts={ruleState.conflicts}
        onUpdated={onUpdated}
        equipCards={equipCards}
        longRestOpen={longRestOpen}
        onLongRestClose={() => setLongRestOpen(false)}
      />}

      {!readOnly && <SheetHpDialog
        open={hpOpen}
        onClose={() => setHpOpen(false)}
        character={character}
        maxHp={maxHP}
        maxHpBreakdown={maxHpBreakdown}
        onUpdated={onUpdated}
        onEvents={onEvents}
        conSaveBonus={ruleState.savingThrowBonuses.con}
        sheetCtx={sheetCtx}
        passives={passives}
        encounterApply={encounterApply}
      />}
    </div>
  );
};

export default CharacterSheet;
