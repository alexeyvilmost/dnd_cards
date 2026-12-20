import {actionsApi, classesApi} from '../api/client';
import {loadAssembly} from '../character/assemble';
import {buildSavePayload, characterToDraft} from '../character/forgeHelpers';
import {advancePrimaryClassLevelToTotal, totalClassLevel} from '../character/multiclass';
import {syncRuntimeResources} from '../character/resourceInit';
import {resolveCharacterRules} from '../character/rules/resolveCharacterRules';
import {buildCharacterContext, forgeToRuntimeState} from '../character/runtime';
import {collectSheetCombatActionInventory, hydrateSheetCombatCards, loadSheetCombatParticipant} from '../character/sheetCombatTargetRuntime';
import type {CharacterDraft, ForgeCharacter} from '../character/types';
import {isEntityUuid} from '../engine/ids';
import {refreshSoloCombatParticipants} from './engine';
import {readLaboratorySession, readStoredLaboratoryScene, saveLaboratorySession} from './laboratorySession';
import {signedMovementBudget, withMovementBudget} from './movementLedger';
import {effectiveCombatActorSpeedFt} from './tacticalGrid';
import {controlledCharacterIds, type SoloCombatState} from './types';

// Keep only the choices that a temporary demotion can hide. The snapshot lives
// on the browser's copy of the sheet and travels with start/previous attempts.
interface LaboratoryCharacter extends ForgeCharacter {
  laboratoryBuild?: Pick<CharacterDraft, 'classLevels' | 'subclassIds'> & {
    prepared: Record<string, string[]>;
    spellIds: string[];
  };
}

function classDistribution(draft: CharacterDraft, level: number) {
  const levels = advancePrimaryClassLevelToTotal(draft, level);
  let remove = totalClassLevel(levels) - level;
  const priority = Object.keys(levels).filter(key => key !== draft.classId).reverse();
  if (draft.classId) priority.push(draft.classId);
  for (const id of priority) {
    if (remove <= 0) break;
    const reduction = Math.min(remove, levels[id]);
    levels[id] -= reduction;
    remove -= reduction;
    if (!levels[id]) delete levels[id];
  }
  return levels;
}

/** Rebuild through Forge, then let the ordinary sheet participant compiler
 * resolve equipment, spell access, active effects and action formulas. */
export async function prepareLaboratoryCharacter(source: LaboratoryCharacter, level: number): Promise<LaboratoryCharacter> {
  if (!Number.isSafeInteger(level) || level < 1 || level > 20) throw Error('Выберите уровень от 1 до 20.');
  if (source.level === level) return source;
  const draft = characterToDraft(structuredClone(source));
  const build: NonNullable<LaboratoryCharacter['laboratoryBuild']> = {
    classLevels: draft.classLevels, subclassIds: draft.subclassIds, spellIds:draft.spellIds,
    ...source.laboratoryBuild, prepared:{...source.laboratoryBuild?.prepared},
  };
  draft.classLevels = classDistribution({...draft, classLevels:build.classLevels}, level);
  draft.level = level;
  const selections = await Promise.all(Object.entries(build.subclassIds ?? {}).map(async ([owner, subclass]) => {
    const levels = draft.classLevels?.[owner];
    if (!levels || levels < ((await classesApi.getClass(owner)).subclass_level ?? 3)) return [];
    return [[owner, subclass] as const];
  }));
  draft.subclassIds = Object.fromEntries(selections.flat());
  draft.subclassId = draft.classId ? draft.subclassIds[draft.classId] ?? null : null;
  // The character's previous automatic spell grants are level-dependent.
  // Only legacy spell_ids and newly resolved grants should be projected.
  draft.grantedSpellSlugs = (source.spell_ids ?? []).filter(id => !isEntityUuid(id));
  draft.spellIds = build.spellIds;
  const assembled = await loadAssembly(draft);
  for (const choice of assembled.pendingChoices.filter(row => row.source === 'prepared_spell')) {
    const allowed = choice.allowedOptionIds ?? [];
    const selected = build.prepared[choice.id] ?? draft.resolvedChoices[choice.id] ?? [];
    build.prepared[choice.id] = selected;
    const prepared = [...new Set([...selected.filter(id => allowed.includes(id)), ...allowed])].slice(0,choice.count);
    if (prepared.length < choice.count) {
      throw Error(`На этом уровне нужно подготовить ${choice.count} заклинаний. В книге доступно ${prepared.length}. Выберите другой уровень или пополните книгу в кузнице.`);
    }
    draft.resolvedChoices = {...draft.resolvedChoices, [choice.id]: prepared};
  }
  const rules = resolveCharacterRules({draft, assembled});
  const payload = buildSavePayload(draft, assembled, rules, source.current_hp, source.max_hp);
  const character: LaboratoryCharacter = {...source, ...payload, laboratoryBuild: build,
    spell_ids: [...new Set([...(payload.spell_ids ?? []), ...draft.grantedSpellSlugs, ...rules.spells.known.filter(isEntityUuid)])],
  };
  // Rebuild the pool set as well as counts. Dropping a level can remove a
  // whole slot tier or hit-die size. Keep spent item charges and turn costs.
  const runtime = forgeToRuntimeState(character);
  const cards = await hydrateSheetCombatCards({character, cards:new Map()});
  const equipped = Object.values(runtime.equipment).flatMap(id => id && cards.has(id) ? [cards.get(id)!] : []);
  const ctx = {...buildCharacterContext(rules, draft, equipped, assembled.klass),
    attunedIds: Array.isArray(character.turn_state?.attuned_ids) ? character.turn_state.attuned_ids as string[] : []};
  const inventory = await collectSheetCombatActionInventory({assembled, character, runtime, cards});
  const pools = syncRuntimeResources(ctx, assembled, runtime, rules.freeuseSpells, [...cards.values()], inventory.grantedActions);
  return {...character, resources:pools.resources, max_resources:pools.maxResources};
}

export async function changeLaboratoryLevel(state: SoloCombatState, level: number, active = () => true) {
  const id = state.characterId;
  const original = readStoredLaboratoryScene(id);
  const session = readLaboratorySession(id);
  const changed = 'Сцена изменилась. Откройте её заново.';
  if (!session || session.state.world.id !== state.world.id || session.state.world.revision !== state.world.revision
    || session.state.boardRevision !== state.boardRevision || session.characters[id].level !== state.world.actors[id].character.level) {
    throw Error(changed);
  }
  if (state.outcome !== 'active' || state.world.pendingResolution || state.pendingD20Interrupt
    || state.pendingTriggeredAction || state.pendingDeathSave || state.pendingInterception || state.pendingInterceptionTrigger
    || state.pendingRollInfluenceResume || state.pendingTurnStartGrappleDamage || state.pendingAlertSwapActorIds?.length
    || state.playerMovement || state.pendingAdditionalMovement || state.pendingMovementStep) {
    throw Error('Завершите текущее действие перед сменой уровня.');
  }
  const [character, basic] = await Promise.all([
    prepareLaboratoryCharacter(session.characters[id], level), actionsApi.getActions({type:'basic',limit:100}),
  ]);
  const characters = {...session.characters, [id]:character};
  const participants = await Promise.all(controlledCharacterIds(state).map(actorId =>
    loadSheetCombatParticipant({character: characters[actorId], basicActions:basic.actions, cards:new Map()})));
  const refreshed = await refreshSoloCombatParticipants({state, participants});
  const speed = effectiveCombatActorSpeedFt(state, id);
  const budget = signedMovementBudget(state, id, speed) + effectiveCombatActorSpeedFt(refreshed, id) - speed;
  const next = withMovementBudget({...refreshed, boardRevision:state.boardRevision + 1,
    world:{...refreshed.world,revision:state.world.revision+1}}, id, budget);
  if (!active() || readStoredLaboratoryScene(id) !== original) throw Error(changed);
  saveLaboratorySession(id, next, characters, false, null);
}
