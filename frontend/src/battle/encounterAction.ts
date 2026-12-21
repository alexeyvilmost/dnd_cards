import type { ForgeCharacter } from '../character/types';
import type { SheetCombatParticipantSeed } from '../character/sheetCombatSession';
import type { EngineEvent } from '../mvp/contracts';
import type { CharacterRuntimeCommandEvent } from '../character/api';
import { actionForcesTargetSave } from '../character/actionSheet';
import { collectSheetPrimitiveChoices, executeSheetCanonicalAction } from '../character/sheetActionOrchestrator';
import { UNARMED_STRIKE_CHOICE_ID } from '../character/sheetCombatDeclaration';
import { isEncounterAttackPrimitive, sheetPrimitiveType } from '../character/sheetPrimitiveUi';
import { buildSheetCanonicalCommand, type SheetCanonicalCommandInput } from '../character/sheetCanonicalCommand';
import { collectSheetSpellCastOptions, requireSheetSpellCastOption } from '../character/sheetSpellCastingUi';
import { composeSheetRuntimeRuleset, prepareSheetAtomicWorldCommit } from '../character/sheetAtomicWorldCommit';
import { createEncounterCombatSession, executeSheetCombatAction, mergeSheetCombatParticipantWorlds, sheetCombatEngineEvents } from '../character/sheetCombatSession';
import { projectSheetCompanionParticipantWorld, sheetParticipantCatalog } from '../character/sheetCompanionInteraction';
import { describeEngineEvent } from '../engine/events';
import { collectInPlayActionChoices } from '../mechanics/collectChoices';
import { parseActivationCastTime } from '../rules-core/activationCastTime';
import { canonicalSha256Sync } from '../rules-core/determinism';
import { prepareRoguelikeCombatParticipant, type FrozenCombatCatalog } from '../roguelike/combatCatalog';
import { createRoguelikeCombatRandom } from '../roguelike/combatWorker';

// Only the API calls this boundary. It loads and locks both linked characters,
// supplies the room turn, and authenticates a distinct consent from the target.
interface EncounterActionInput {
  character: ForgeCharacter;
  target: ForgeCharacter;
  catalog: FrozenCombatCatalog;
  basicActionIds: string[];
  commandId: string;
  seed?: string;
  round: number;
  actionId: string;
  spellOptionId?: string;
  choices?: Record<string, string[]>;
  relation: 'ally' | 'enemy' | 'neutral';
}

export async function executeEncounterAction(input: EncounterActionInput) {
  const participants: SheetCombatParticipantSeed[] = [];
  for (const character of [input.character, input.target]) {
    const build = await prepareRoguelikeCombatParticipant(character, input.catalog, input.basicActionIds, { linkedEncounter: true });
    if (build.status !== 'ready') return build;
    participants.push(build.participant);
  }
  return resolveEncounterAction(input, participants);
}

const sharedResults = new Set<EngineEvent['type']>([
  'roll', 'damage', 'healing', 'damage_reduction', 'temp_hp', 'condition_applied', 'effect_applied', 'stabilized',
]);

// The sheet journal has a narrower, versioned RollLog contract. Keep its
// visible rows compatible and preserve the original calculation (including
// armour breakdown and draw ordinals) in an inert per-owner observation.
function journalRows(row: CharacterRuntimeCommandEvent): CharacterRuntimeCommandEvent[] {
  const original = row.payload;
  const payload = structuredClone(original);
  if ('roll' in payload && payload.roll) {
    const { kind, dice, advantage, modifiers, total, target, outcome, text } = payload.roll;
    payload.roll = { kind, advantage, total, modifiers, text, ...(outcome && { outcome }),
      dice: dice.map(({ drawOrdinal: _draw, role: _role, ...die }) => die),
      ...(target && { target: { type: target.type, value: target.value } }) };
  }
  if (payload.type === 'damage') {
    delete payload.calculation;
    delete payload.saveFacts;
    delete payload.deferredConsequences;
    delete payload.deferredSourceConsequences;
  }
  if (payload.type === 'damage_reduction') delete payload.sourceEntityIds;
  if (canonicalSha256Sync(payload) === canonicalSha256Sync(original)) return [row];
  return [{ ...row, payload }, {
    character_id: row.character_id, type: 'domain_event',
    payload: { type: 'domain_event', ownerActorId: row.character_id,
      event: { kind: 'encounter_calculation', data: { original } } },
  }];
}

export function resolveEncounterAction(
  input: Omit<EncounterActionInput, 'character' | 'target' | 'catalog' | 'basicActionIds'>,
  participants: SheetCombatParticipantSeed[],
) {
  const [source, target] = participants;
  if (participants.length !== 2 || source.character.id === target.character.id || source.character.current_hp < 1
    || participants.some(p => p.character.access_mode !== 'owner' || p.character.id !== p.canonical.actorId)) {
    throw new Error('Для действия нужны два доступных листа и действующий персонаж в сознании.');
  }
  const action = source.canonical.actions.find(a => a.id === input.actionId);
  const targeting = action?.targeting;
  if (!action || !targeting || !['ally', 'enemy', 'neutral'].includes(input.relation)
    || !targeting.allowedRelations.includes(input.relation) || targeting.rangeFt < 5) {
    throw new Error('Действие недоступно для выбранной цели.');
  }
  const activation = action.mechanics.activation as Record<string, unknown> | undefined;
  const time = parseActivationCastTime(action.mechanics);
  if (activation?.trigger || ['passive', 'reaction', 'triggered'].includes(String(activation?.mode))
    || time.status === 'invalid' || (time.status === 'valid' && time.policy.seconds > 6)) {
    throw new Error('Этому действию требуется отдельная фаза.');
  }
  const spell = action.kind === 'spell'
    ? requireSheetSpellCastOption(collectSheetSpellCastOptions({ runtime: source.canonical, action }), input.spellOptionId ?? '').declaration
    : undefined;
  if (spell?.mode === 'ritual' || (!spell && input.spellOptionId)) throw new Error('Недоступная оплата заклинания.');
  const primitive = sheetPrimitiveType(action.mechanics);
  if (primitive && !isEncounterAttackPrimitive(primitive)) throw new Error('Для этого действия нужен отдельный боевой сценарий.');
  const required = primitive
    ? collectSheetPrimitiveChoices({ action, runtime: source.canonical }, 'encounter')
    : collectInPlayActionChoices(action.mechanics, { kind: 'other', id: action.id, name: action.name });
  const choices = input.choices ?? {};
  if ((choices[UNARMED_STRIKE_CHOICE_ID] && choices[UNARMED_STRIKE_CHOICE_ID][0] !== 'damage')
    || required.length !== Object.keys(choices).length || required.some(choice => {
    const picked = choices[choice.id];
    return !Array.isArray(picked) || picked.length !== choice.count || new Set(picked).size !== picked.length
      || picked.some(value => !choice.items?.some(item => item.id === value));
  })) throw new Error('Проверьте параметры выбранного действия.');
  const ruleset = composeSheetRuntimeRuleset(participants.map(p => p.canonical.world.ruleset));
  const combat = primitive ? createEncounterCombatSession(source, target) : null;
  const world = combat?.world ?? mergeSheetCombatParticipantWorlds({
    seeds: participants, worldId: 'encounter:' + input.commandId, ruleset, sceneMode: 'encounter',
  });
  if (world.scene.mode !== 'encounter') throw new Error('Нужен ход боя.');
  world.scene.round = input.round;
  const actorId = source.character.id, targetId = target.character.id;
  const declaration: SheetCanonicalCommandInput = {
    sceneMode: 'encounter', targetIds: [targetId], spell,
    ...(required.length ? { choices } : {}),
    // The shared initiative board has no coordinates. Both owners explicitly
    // agree to this open, adjacent scenario; arbitrary browser facts are forbidden.
    factsByTarget: { [targetId]: {
      factsSource: 'scenario', boardRevision: world.revision, relation: input.relation,
      distanceFt: 5, lineOfSight: true, cover: 'none', willing: true,
    } },
  };
  buildSheetCanonicalCommand({ world, actorId, action, primitiveType: primitive ?? '', commandId: input.commandId, declaration });
  const presentation = source.actionPresentation?.[action.id];
  const contentManifestHash = canonicalSha256Sync({ ruleset, action, declaration, round: input.round });
  const summary = {
    status: 'ready' as const, contentManifestHash,
    public: {
      name: action.name, save: actionForcesTargetSave(action.mechanics),
      entityType: presentation?.entityType, entityId: presentation?.entityId,
    },
  };
  // Preview has no entropy, no dice, no payment and no calculated outcome.
  if (!input.seed) return summary;
  // Include listeners owned only by the other actor. Weapon templates are
  // rebound to the attacking actor when dispatching PerformWeaponAttack.
  const catalog = sheetParticipantCatalog(participants.map(({ canonical }) => ({
    ...canonical, actions: canonical.actions.filter(candidate => {
      const activation = candidate.mechanics.activation as Record<string, unknown> | undefined;
      return canonical === source.canonical || !!activation?.trigger || activation?.mode === 'reaction';
    }).map(candidate => combat ? canonical.combatActionTemplates?.[candidate.id] ?? candidate : candidate),
  })));
  const runtime = { ...source.canonical, world, catalog };
  const rng = createRoguelikeCombatRandom(input.seed, 0).rng;
  const transition = combat && executeSheetCombatAction({
    session: { ...combat, catalog }, actorId, actionId: action.id, commandId: input.commandId, declaration, rng,
  });
  const result = transition ? {
    canonicalWorld: transition.nextWorld, pendingResolution: transition.nextWorld.pendingResolution,
    ruleEvents: transition.events, events: sheetCombatEngineEvents(transition.events),
  } : executeSheetCanonicalAction({
    canonical: { runtime, action }, state: world.actors[actorId].runtime,
    commandId: input.commandId, declaration, resolveTargetSaves: true,
    rng,
  });
  if (result.pendingResolution || result.events.some(e => e.type === 'movement' || e.type === 'world_interaction'
    || e.type === 'area_damage' || e.type === 'area_healing' || e.type === 'area_effect')) {
    throw new Error('Действие требует решения или поля боя.');
  }
  const prepared = prepareSheetAtomicWorldCommit({
    commandId: input.commandId,
    participants: participants.map(participant => ({
      ...participant,
      world: projectSheetCompanionParticipantWorld({
        participant, mergedBefore: world, mergedAfter: result.canonicalWorld, commandId: input.commandId,
      }),
    })),
    events: (result.ruleEvents ?? []).map(event => {
      if (event.payload.type !== 'EngineEventRecorded' || sharedResults.has(event.payload.event.type)) return event;
      return { ...event, payload: { ...event.payload, targetIds: [] } };
    }),
  });
  // Resource, boon, item and private event payloads belong only to their owner.
  // Never send the other character's world, resource totals or inventory.
  const share = (event: EngineEvent) => sharedResults.has(event.type);
  const outcome = result.events.filter(share).map(describeEngineEvent).join(' · ');
  const preparedCommand = { ...prepared.request, events: prepared.request.events.flatMap(journalRows) };
  return { ...summary, preparedCommand, public: { ...summary.public, outcome } };
}
