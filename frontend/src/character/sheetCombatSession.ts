import type { CharacterContext, EngineEvent, RuntimeState } from '../mvp/contracts';
import type { PendingChoice } from '../mechanics/collectChoices';
import {
  createWorld,
  type ActorState,
  type DecisionResponse,
  type GameCommand,
  type RuleActionDefinition,
  type RulesCatalog,
  type RulesetReference,
  type UncommittedRuleEvent,
  type WorldState,
} from '../rules-core/domain';
import {
  canonicalSha256Sync,
  canonicalStringify,
  createLogicalClock,
  createSequentialIdFactory,
} from '../rules-core/determinism';
import { InMemoryRulesSession } from '../rules-core/session';
import { migrateWorldState } from '../rules-core/worldMigration';
import { compileDeclaredMechanicsTargeting } from '../rules-core/actionTargeting';
import { bindEquippedWeaponActionContext } from '../engine/weapon';
import {
  LIGHT_WEAPON_EXTRA_ATTACK_PRIMITIVE,
  WEAPON_ATTACK_PRIMITIVE,
} from '../rules-core/weaponActionPolicies';
import { lightWeaponExtraAttackUseKey } from '../rules-core/lightWeaponExtraAttack';
import type {
  CharacterRuntimeCommandEvent,
  CharacterRuntimeCommandRequest,
  CharacterRuntimeCommandResponse,
} from './api';
import { runtimeInventoryPayload, writeRulesEngineRuntimeTurnState } from './runtime';
import {
  projectSheetCanonicalPersistence,
  type SheetCanonicalResourceBindings,
  type SheetCanonicalRuntime,
} from './sheetCanonicalWorld';
import {
  buildSheetCanonicalCommand,
  stageSheetScenarioObjects,
  type SheetCanonicalCommandInput,
} from './sheetCanonicalCommand';
import {
  UNARMED_STRIKE_CHOICE_ID,
  UNARMED_STRIKE_PRIMITIVE,
} from './sheetCombatDeclaration';
import type { ForgeCharacter } from './types';
import type { Action, Spell } from '../types';
import { acceptedRuntimeCommandReceipt } from './sheetRuntimeCommand';
import {
  actionBelongsToSheetCombatSlice,
  assertCertifiedSheetCombatActorAccess,
  assertCertifiedSheetCombatActorAction,
  type CertifiedSheetCombatCatalog,
} from './sheetCombatCertifiedCatalog';

export const SHEET_COMBAT_SESSION_KEY = 'canonical_pending_combat_v1' as const;
export const SHEET_COMBAT_SESSION_SCHEMA_VERSION = 1 as const;

const COMBAT_PRIMITIVES = new Set([
  'burning_hands_objects',
  'area_object_push',
  'magic_missile',
  UNARMED_STRIKE_PRIMITIVE,
  WEAPON_ATTACK_PRIMITIVE,
  LIGHT_WEAPON_EXTRA_ATTACK_PRIMITIVE,
]);

export interface SheetCombatSessionEnvelope {
  schemaVersion: typeof SHEET_COMBAT_SESSION_SCHEMA_VERSION;
  /** Authority marker shared by the atomic participant mirrors. */
  continuationOwnerCharacterId: string;
  sourceCharacterId: string;
  participantRevisions: Record<string, number>;
  catalogActions: RuleActionDefinition[];
  certifiedActionIdsByActor: Record<string, string[]>;
  /** Absent on saved L1 continuations, which retain their original certificate gate. */
  catalogAuthority?: 'live';
  catalogManifestHash?: string;
  resourceBindingsByActor: Record<string, SheetCanonicalResourceBindings>;
  world: WorldState;
}

export interface SheetCombatSession {
  sourceCharacterId: string;
  participantRevisions: Record<string, number>;
  catalogActions: readonly RuleActionDefinition[];
  certifiedActionIdsByActor: Readonly<Record<string, readonly string[]>>;
  catalogAuthority?: 'live';
  catalogManifestHash?: string;
  resourceBindingsByActor: Readonly<Record<string, SheetCanonicalResourceBindings>>;
  world: WorldState;
  catalog: RulesCatalog;
}

export interface SheetCombatParticipantSeed {
  buildChoices?: readonly PendingChoice[];
  character: ForgeCharacter;
  canonical: SheetCanonicalRuntime;
  /** Complete data-owned rest context used by the sheet and roguelike camp. */
  restContext?: CharacterContext & { passives?: Record<string, unknown>[] };
  /** Optional presentation data; mechanics remain owned by canonical.actions. */
  actionPresentation?: Record<string, {
    imageUrl?: string | null;
    description?: string;
    sourceLabel?: string;
    entityType?: 'action' | 'spell';
    entityId?: string;
    actionRef?: Action;
    spellRef?: Spell;
  }>;
}

export interface SheetCombatTransition {
  commandId: string;
  base: SheetCombatSession;
  nextWorld: WorldState;
  events: readonly UncommittedRuleEvent[];
}

export interface PreparedSheetCombatCommit {
  request: CharacterRuntimeCommandRequest;
  committedSession: SheetCombatSession;
}

export interface SheetRuntimeCommandStore {
  commit(request: CharacterRuntimeCommandRequest): Promise<CharacterRuntimeCommandResponse>;
}

export class SheetCombatSessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SheetCombatSessionError';
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function cloneActorActionIds(
  value: Readonly<Record<string, readonly string[]>>,
): Record<string, string[]> {
  return Object.fromEntries(Object.entries(value).map(([actorId, actionIds]) => [
    actorId,
    [...actionIds],
  ]));
}

function liveRuleset(reference: RulesetReference): RulesetReference {
  const releaseId = 'sheet:2024:combat-runtime-v2';
  return {
    systemId: reference.systemId,
    releaseId,
    contentHash: canonicalSha256Sync({
      releaseId,
      systemId: reference.systemId,
      errataVersion: reference.errataVersion,
    }),
    errataVersion: reference.errataVersion,
  };
}

function liveManifestHash(
  actions: readonly RuleActionDefinition[],
  actionIdsByActor: Readonly<Record<string, readonly string[]>>,
  world: WorldState,
): string {
  return canonicalSha256Sync({
    actions: [...actions].sort((left, right) => left.id.localeCompare(right.id)),
    actionIdsByActor: Object.fromEntries(Object.entries(actionIdsByActor).sort(([left], [right]) => left.localeCompare(right))
      .map(([actorId, ids]) => [actorId, [...ids].sort()])),
    spellcastingAccessByActor: Object.fromEntries(Object.keys(actionIdsByActor).sort().map((actorId) => [
      actorId, world.actors[actorId]?.spellcastingAccess ?? null,
    ])),
  });
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function primitiveType(action: RuleActionDefinition): string {
  const primitive = object(action.mechanics.primitive);
  const type = primitive?.type;
  if (typeof type !== 'string' || !COMBAT_PRIMITIVES.has(type)) {
    throw new SheetCombatSessionError(
      `${action.id} is not an approved pending-combat primitive`,
    );
  }
  return type;
}

function canonicalUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

export function newSheetRuntimeCommandId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
    const random = Math.floor(Math.random() * 16);
    return (character === 'x' ? random : (random & 0x3) | 0x8).toString(16);
  });
}

function requireRuntimeRevision(character: ForgeCharacter): number {
  const revision = character.runtime_revision;
  if (!Number.isSafeInteger(revision) || Number(revision) < 0) {
    throw new SheetCombatSessionError(
      `${character.id} has no server-owned runtime_revision`,
    );
  }
  return Number(revision);
}

function buildCatalog(actions: readonly RuleActionDefinition[]): RulesCatalog {
  const byId = new Map<string, RuleActionDefinition>();
  for (const raw of actions) {
    const action = clone(raw);
    const previous = byId.get(action.id);
    if (previous && canonicalStringify(previous) !== canonicalStringify(action)) {
      throw new SheetCombatSessionError(`Conflicting combat action ${action.id}`);
    }
    byId.set(action.id, action);
  }
  const stable = [...byId.values()].sort((left, right) => left.id.localeCompare(right.id));
  return {
    getAction: (id) => byId.get(id),
    listActions: () => stable,
  };
}

function actorReferencesForObject(value: WorldState['objects'][string]): string[] {
  return [...new Set([
    value.ownerActorId,
    value.carriedByActorId,
    value.sourceActorId,
    value.heldByActorId,
    value.attunedToActorId,
    value.illumination?.sourceActorId,
    ...(value.prestidigitation ?? []).map((entry) => entry.sourceActorId),
  ].filter((candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0))];
}

function participantActorClosure(world: WorldState, participantId: string): Set<string> {
  if (!world.actors[participantId]) {
    throw new SheetCombatSessionError(`Canonical world misses participant ${participantId}`);
  }
  const closure = new Set([participantId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const actor of Object.values(world.actors)) {
      const ownerId = actor.familiarState?.ownerActorId ?? actor.ownedSummon?.ownerActorId;
      const referencedByChain = [...closure].some((ownerActorId) => (
        world.actors[ownerActorId]?.warlockPacts?.chain?.activeFamiliar?.actorId === actor.id
      ));
      if (!closure.has(actor.id) && ((ownerId && closure.has(ownerId)) || referencedByChain)) {
        if (actor.kind !== 'summonedActor') {
          throw new SheetCombatSessionError(
            `${actor.id} is owned by ${participantId} but is not a summonedActor`,
          );
        }
        closure.add(actor.id);
        changed = true;
      }
    }
  }
  const unowned = Object.values(world.actors).filter((actor) => !closure.has(actor.id));
  if (unowned.length) {
    throw new SheetCombatSessionError(
      `${participantId} canonical world contains actors outside its ownership closure: ${unowned.map((actor) => actor.id).join(', ')}`,
    );
  }
  return closure;
}

function insertExact<T>(
  target: Record<string, T>,
  id: string,
  value: T,
  label: string,
): void {
  const previous = target[id];
  if (previous !== undefined && canonicalStringify(previous) !== canonicalStringify(value)) {
    throw new SheetCombatSessionError(`Conflicting ${label} ${id} across participant worlds`);
  }
  if (previous === undefined) target[id] = clone(value);
}

/**
 * Merge every participant-owned lifecycle closure. This deliberately carries
 * summoned familiars, Pact objects, concentrations and durable ledgers; a
 * fresh two-sheet encounter must not erase facts that existed before it.
 */
export function mergeSheetCombatParticipantWorlds(input: {
  seeds: readonly SheetCombatParticipantSeed[];
  /** Scene-owned creatures take part in resolution but are not CharacterV3 rows. */
  sceneActors?: readonly ActorState[];
  ruleset: WorldState['ruleset'];
  worldId: string;
  sceneMode: 'exploration' | 'encounter';
}): WorldState {
  const participantIds = input.seeds.map(({ character }) => character.id);
  const participantSet = new Set(participantIds);
  const actors: Record<string, ActorState> = {};
  const objects: WorldState['objects'] = {};
  const concentrations: WorldState['concentrations'] = {};
  const attackActions: WorldState['attackActions'] = {};
  const grapples: WorldState['grapples'] = {};
  const processedCommandIds = new Set<string>();
  let revision = 0;
  let logicalClock = 0;

  for (const { character, canonical } of input.seeds) {
    const sourceWorld = migrateWorldState(clone(canonical.world));
    if (sourceWorld.pendingResolution) {
      throw new SheetCombatSessionError(
        `${character.id} has an unresolved canonical decision; resolve it before opening a new combat`,
      );
    }
    const closure = participantActorClosure(sourceWorld, character.id);
    revision = Math.max(revision, sourceWorld.revision);
    logicalClock = Math.max(logicalClock, sourceWorld.logicalClock);
    sourceWorld.processedCommandIds.forEach((id) => processedCommandIds.add(id));

    for (const actorId of closure) {
      insertExact(actors, actorId, sourceWorld.actors[actorId], 'actor');
    }
    for (const object of Object.values(sourceWorld.objects)) {
      const references = actorReferencesForObject(object);
      if (!references.length) {
        throw new SheetCombatSessionError(
          `${character.id} canonical object ${object.id} has no participant ownership/source reference`,
        );
      }
      if (!references.some((actorId) => closure.has(actorId))
        || references.some((actorId) => !closure.has(actorId))) {
        throw new SheetCombatSessionError(
          `${character.id} canonical object ${object.id} crosses its participant ownership closure`,
        );
      }
      insertExact(objects, object.id, object, 'world object');
    }
    for (const [sourceActorId, concentration] of Object.entries(sourceWorld.concentrations)) {
      if (sourceActorId !== concentration.sourceActorId || !closure.has(sourceActorId)
        || concentration.effectLinks.some((link) => !closure.has(link.actorId))) {
        throw new SheetCombatSessionError(
          `${character.id} concentration ${concentration.id} crosses its participant ownership closure`,
        );
      }
      insertExact(concentrations, sourceActorId, concentration, 'concentration');
    }
    for (const [id, attackAction] of Object.entries(sourceWorld.attackActions)) {
      if (!closure.has(attackAction.actorId)) {
        throw new SheetCombatSessionError(
          `${character.id} Attack action ${id} crosses its participant ownership closure`,
        );
      }
      insertExact(attackActions, id, attackAction, 'Attack action');
    }
    for (const [id, grapple] of Object.entries(sourceWorld.grapples)) {
      if (!closure.has(grapple.grapplerActorId) || !closure.has(grapple.targetActorId)) {
        throw new SheetCombatSessionError(
          `${character.id} grapple ${id} crosses its participant ownership closure`,
        );
      }
      insertExact(grapples, id, grapple, 'grapple');
    }
  }

  for (const actorId of participantSet) {
    if (!actors[actorId]) throw new SheetCombatSessionError(`Merged world misses ${actorId}`);
  }
  for (const sceneActor of input.sceneActors ?? []) {
    if (participantSet.has(sceneActor.id)) {
      throw new SheetCombatSessionError(`Scene actor conflicts with participant ${sceneActor.id}`);
    }
    insertExact(actors, sceneActor.id, sceneActor, 'scene actor');
  }
  for (const object of Object.values(objects)) {
    const missing = actorReferencesForObject(object).filter((actorId) => !actors[actorId]);
    if (missing.length) {
      throw new SheetCombatSessionError(
        `Merged object ${object.id} references missing actors: ${missing.join(', ')}`,
      );
    }
  }

  const base = createWorld({
    id: input.worldId,
    ruleset: clone(input.ruleset),
    actors: Object.values(actors).map(clone),
    objects: Object.values(objects).map(clone),
  });
  const world: WorldState = {
    ...base,
    revision,
    logicalClock,
    processedCommandIds: [...processedCommandIds].sort(),
    concentrations: clone(concentrations),
    attackActions: clone(attackActions),
    grapples: clone(grapples),
  };
  if (input.sceneMode === 'encounter') {
    world.scene = {
      mode: 'encounter',
      initiative: [...participantIds],
      activeIndex: 0,
      round: 1,
      turnStarted: true,
    };
  }
  world.actors = Object.fromEntries(Object.entries(world.actors).map(([id, actor]) => [id,
    { ...actor, runtime: { ...actor.runtime, encounterActive: input.sceneMode === 'encounter' } },
  ]));
  return migrateWorldState(world);
}

function sessionFromEnvelope(envelope: SheetCombatSessionEnvelope): SheetCombatSession {
  if (envelope.catalogAuthority !== undefined && envelope.catalogAuthority !== 'live') {
    throw new SheetCombatSessionError('Combat continuation has an unknown catalog authority');
  }
  if (envelope.catalogAuthority === 'live' && typeof envelope.catalogManifestHash !== 'string') {
    throw new SheetCombatSessionError('Combat continuation misses its frozen catalog manifest');
  }
  const catalogActions = clone(envelope.catalogActions)
    .sort((left, right) => left.id.localeCompare(right.id));
  const world = migrateWorldState(clone(envelope.world));
  const participantIds = Object.keys(envelope.participantRevisions).sort();
  const certifiedActorIds = Object.keys(envelope.certifiedActionIdsByActor).sort();
  const resourceBindingActorIds = Object.keys(envelope.resourceBindingsByActor).sort();
  if (envelope.continuationOwnerCharacterId !== envelope.sourceCharacterId
    || !world.actors[envelope.continuationOwnerCharacterId]
    || !world.actors[envelope.sourceCharacterId]
    || participantIds.some((actorId) => !world.actors[actorId])
    || canonicalStringify(certifiedActorIds) !== canonicalStringify(participantIds)
    || canonicalStringify(resourceBindingActorIds) !== canonicalStringify(participantIds)) {
    throw new SheetCombatSessionError('Combat continuation participants do not match its world');
  }
  for (const [actorId, revision] of Object.entries(envelope.participantRevisions)) {
    if (!Number.isSafeInteger(revision) || revision < 0 || !world.actors[actorId]) {
      throw new SheetCombatSessionError('Combat continuation has an invalid runtime revision');
    }
  }
  const catalog = buildCatalog(catalogActions);
  for (const [actorId, actionIds] of Object.entries(envelope.certifiedActionIdsByActor)) {
    if (!Array.isArray(actionIds)
      || actionIds.some((actionId) => typeof actionId !== 'string' || !catalog.getAction(actionId))
      || new Set(actionIds).size !== actionIds.length) {
      throw new SheetCombatSessionError(
        `Combat continuation has an invalid certified action set for ${actorId}`,
      );
    }
  }
  if (world.ruleset.contentHash !== envelope.world.ruleset.contentHash) {
    throw new SheetCombatSessionError('Combat continuation ruleset is inconsistent');
  }
  return {
    sourceCharacterId: envelope.sourceCharacterId,
    participantRevisions: clone(envelope.participantRevisions),
    catalogActions,
    certifiedActionIdsByActor: clone(envelope.certifiedActionIdsByActor),
    catalogAuthority: envelope.catalogAuthority,
    catalogManifestHash: envelope.catalogManifestHash,
    resourceBindingsByActor: clone(envelope.resourceBindingsByActor),
    world,
    catalog,
  };
}

export function readSheetCombatSession(
  turnState: Record<string, unknown> | null | undefined,
  viewingCharacterId: string,
  currentRuntimeRevision?: number,
  expectedRuleset?: RulesetReference,
): SheetCombatSession | null {
  const raw = turnState?.[SHEET_COMBAT_SESSION_KEY];
  if (raw == null) return null;
  const value = object(raw);
  if (value?.schemaVersion !== SHEET_COMBAT_SESSION_SCHEMA_VERSION
    || typeof value.continuationOwnerCharacterId !== 'string'
    || typeof value.sourceCharacterId !== 'string'
    || !object(value.participantRevisions)
    || !Array.isArray(value.catalogActions)
    || !object(value.certifiedActionIdsByActor)
    || !object(value.resourceBindingsByActor)
    || !object(value.world)) {
    throw new SheetCombatSessionError('Persisted combat continuation is malformed');
  }
  const session = sessionFromEnvelope(value as unknown as SheetCombatSessionEnvelope);
  if (!(viewingCharacterId in session.participantRevisions)) {
    throw new SheetCombatSessionError('This sheet is not a combat-continuation participant');
  }
  // A completed L1 continuation is a disposable view of already committed
  // CharacterV3 runtime. New actions must compile against the live catalog;
  // unresolved historical decisions retain their original certificate gate.
  if (session.catalogAuthority !== 'live' && !session.world.pendingResolution) return null;
  const currentRuleset = session.catalogAuthority === 'live'
    ? liveRuleset(session.world.ruleset)
    : expectedRuleset;
  if (currentRuleset
    && canonicalStringify(session.world.ruleset) !== canonicalStringify(currentRuleset)) {
    // A completed continuation is only a convenience snapshot: actor runtime
    // has already been committed to CharacterV3 and a new action may safely
    // create a session from the current certified release. An unresolved
    // decision may already have spent resources, so it remains fail-closed.
    if (!session.world.pendingResolution) return null;
    throw new SheetCombatSessionError(
      'Ожидающее боевое решение относится к другой версии правил; завершите или сбросьте его явно',
    );
  }
  if (currentRuntimeRevision !== undefined
    && session.participantRevisions[viewingCharacterId] !== currentRuntimeRevision) {
    // Every accepted combat step has already persisted actor runtime to the
    // ordinary CharacterV3 columns. A later non-combat write therefore makes a
    // completed continuation disposable: the next action must rebuild from the
    // fresh sheets instead of failing forever on an obsolete CAS revision.
    if (!session.world.pendingResolution) return null;
    throw new SheetCombatSessionError(
      'Ожидающее боевое решение устарело после изменения листа; перезагрузите участников боя',
    );
  }
  if (session.catalogAuthority === 'live') assertLiveSheetCombatSession(session);
  return session;
}

export function writeSheetCombatSession(
  turnState: Record<string, unknown> | null | undefined,
  session: SheetCombatSession,
): Record<string, unknown> {
  const envelope: SheetCombatSessionEnvelope = {
    schemaVersion: SHEET_COMBAT_SESSION_SCHEMA_VERSION,
    continuationOwnerCharacterId: session.sourceCharacterId,
    sourceCharacterId: session.sourceCharacterId,
    participantRevisions: clone(session.participantRevisions),
    catalogActions: clone([...session.catalogActions]),
    certifiedActionIdsByActor: cloneActorActionIds(session.certifiedActionIdsByActor),
    catalogAuthority: session.catalogAuthority,
    catalogManifestHash: session.catalogManifestHash,
    resourceBindingsByActor: clone(session.resourceBindingsByActor),
    world: migrateWorldState(clone(session.world)),
  };
  return { ...(turnState ?? {}), [SHEET_COMBAT_SESSION_KEY]: envelope };
}

export function hasSheetCombatSession(
  turnState: Record<string, unknown> | null | undefined,
): boolean {
  return turnState?.[SHEET_COMBAT_SESSION_KEY] != null;
}

/** Explicit user-owned discard; runtime HP/resources already committed outside this envelope stay intact. */
export function clearSheetCombatSession(
  turnState: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const next = { ...(turnState ?? {}) };
  delete next[SHEET_COMBAT_SESSION_KEY];
  return next;
}

export function assertCertifiedSheetCombatSession(
  session: SheetCombatSession,
  certified: CertifiedSheetCombatCatalog,
): void {
  if (canonicalStringify(session.world.ruleset) !== canonicalStringify(certified.ruleset)) {
    throw new SheetCombatSessionError('Combat continuation belongs to another certified release');
  }
  for (const action of session.catalogActions) {
    const claimingActorIds = Object.entries(session.certifiedActionIdsByActor)
      .filter(([, actionIds]) => actionIds.includes(action.id))
      .map(([actorId]) => actorId);
    if (!claimingActorIds.length) {
      throw new SheetCombatSessionError(
        `Combat continuation action ${action.id} has no certified actor owner`,
      );
    }
    for (const actorId of claimingActorIds) {
      const actor = session.world.actors[actorId];
      if (!actor) {
        throw new SheetCombatSessionError(`Combat continuation misses participant actor ${actorId}`);
      }
      assertCertifiedSheetCombatActorAction(action, actor, certified);
    }
  }
  for (const actorId of Object.keys(session.participantRevisions)) {
    const actor = session.world.actors[actorId];
    const relevantActionIds = session.certifiedActionIdsByActor[actorId];
    if (!actor) {
      throw new SheetCombatSessionError(`Combat continuation misses participant actor ${actorId}`);
    }
    if (!relevantActionIds) {
      throw new SheetCombatSessionError(`Combat continuation misses actor access for ${actor.id}`);
    }
    assertCertifiedSheetCombatActorAccess(actor, relevantActionIds, certified);
  }
}

/** A newly created continuation is authorized by its compiled actor capabilities and frozen manifest. */
export function assertLiveSheetCombatActorAction(
  action: RuleActionDefinition,
  actor: ActorState,
): RuleActionDefinition {
  if (!actionBelongsToSheetCombatSlice(action)
    || !actor.capabilities.actionIds.includes(action.id)) {
    throw new SheetCombatSessionError(`Actor ${actor.id} cannot execute combat action ${action.id}`);
  }
  return action;
}

export function assertLiveSheetCombatSession(session: SheetCombatSession): void {
  if (session.catalogAuthority !== 'live'
    || canonicalStringify(session.world.ruleset) !== canonicalStringify(liveRuleset(session.world.ruleset))
    || session.catalogManifestHash !== liveManifestHash(
      session.catalogActions, session.certifiedActionIdsByActor, session.world,
    )) {
    throw new SheetCombatSessionError('Combat continuation live catalog or ruleset is inconsistent');
  }
  for (const action of session.catalogActions) {
    const owners = Object.entries(session.certifiedActionIdsByActor)
      .filter(([, ids]) => ids.includes(action.id));
    if (!owners.length) {
      throw new SheetCombatSessionError(`Combat continuation action ${action.id} has no actor owner`);
    }
    for (const [actorId] of owners) {
      const actor = session.world.actors[actorId];
      if (!actor) throw new SheetCombatSessionError(`Combat continuation misses actor ${actorId}`);
      assertLiveSheetCombatActorAction(action, actor);
    }
  }
}

interface SheetCombatInput {
  source: SheetCombatParticipantSeed;
  targets: readonly SheetCombatParticipantSeed[];
  /** Ephemeral targets owned by the scene, not by a writable character sheet. */
  sceneActors?: readonly ActorState[];
  /** The local two-sheet canary models a real ordered encounter without using online encounter state. */
  sceneMode?: 'exploration' | 'encounter';
  /** Solo combat separately executes additional data-owned capabilities through rules-core. */
  allowAdditionalActorActions?: boolean;
}

export async function createSheetCombatSession(input: SheetCombatInput): Promise<SheetCombatSession> {
  if ([input.source, ...input.targets].some(({ character }) => character.current_encounter_id)) {
    throw new SheetCombatSessionError(
      'Linked online-encounter characters require encounter authority',
    );
  }
  return buildSheetCombatSession(input);
}

/** Worker adapter for server-locked linked sheets, never a browser request. */
export function createEncounterCombatSession(source: SheetCombatParticipantSeed, target: SheetCombatParticipantSeed) {
  if (!source.character.current_encounter_id || source.character.current_encounter_id !== target.character.current_encounter_id) {
    throw new SheetCombatSessionError('Combat participants must be linked to the same encounter');
  }
  return buildSheetCombatSession({ source, targets: [target], sceneMode: 'encounter' });
}

function buildSheetCombatSession(input: SheetCombatInput): SheetCombatSession {
  const seeds = [input.source, ...input.targets];
  if (new Set(seeds.map(({ character }) => character.id)).size !== seeds.length) {
    throw new SheetCombatSessionError('Combat participants must be unique');
  }
  for (const { character, canonical } of seeds) {
    if (canonical.actorId !== character.id || !canonical.world.actors[character.id]) {
      throw new SheetCombatSessionError(`Canonical actor does not match ${character.id}`);
    }
    requireRuntimeRevision(character);
  }

  const systemIds = new Set(seeds.map(({ character }) => character.system_id));
  const versions = new Set(seeds.map(({ character }) => character.ruleset_version));
  const releaseIds = new Set(seeds.map(({ canonical }) => canonical.world.ruleset.releaseId));
  const errataVersions = new Set(seeds.map(({ canonical }) => canonical.world.ruleset.errataVersion));
  if (systemIds.size !== 1 || !systemIds.has('dnd5e-2024')
    || versions.size !== 1 || releaseIds.size !== 1 || errataVersions.size !== 1
    || seeds.some(({ character, canonical }) => canonical.world.ruleset.systemId !== character.system_id)) {
    throw new SheetCombatSessionError('Combat participants use incompatible rulesets');
  }
  const actionsByActor = Object.fromEntries(seeds.map(({ character, canonical }) => [
    character.id,
    canonical.actions
      .filter(actionBelongsToSheetCombatSlice)
      .map((action) => {
        const compiled = canonical.catalog.getAction(action.id);
        if (!compiled || canonicalStringify(compiled) !== canonicalStringify(action)) {
          throw new SheetCombatSessionError(`Combat action ${action.id} differs from its canonical catalog`);
        }
        assertLiveSheetCombatActorAction(action, canonical.world.actors[character.id]);
        const template = canonical.combatActionTemplates?.[action.id] ?? action;
        if (template.id !== action.id || !actionBelongsToSheetCombatSlice(template)) {
          throw new SheetCombatSessionError(`Combat template ${action.id} differs from its runnable action`);
        }
        const primitive = object(template.mechanics.primitive)?.type;
        if (primitive === WEAPON_ATTACK_PRIMITIVE
          || primitive === LIGHT_WEAPON_EXTRA_ATTACK_PRIMITIVE) {
          const cards = new Map(canonical.cards.map((card) => [card.id, card] as const));
          let rebound: RuleActionDefinition;
          try {
            const mechanics = bindEquippedWeaponActionContext(
              template.mechanics, canonical.world.actors[character.id].runtime.equipment, cards,
            );
            rebound = { ...template, mechanics, targeting: compileDeclaredMechanicsTargeting(mechanics) };
          } catch (cause) {
            throw new SheetCombatSessionError(
              `Combat template ${action.id} cannot bind to ${character.id}: ${cause instanceof Error ? cause.message : String(cause)}`,
            );
          }
          if (canonicalStringify(rebound) !== canonicalStringify(action)) {
            throw new SheetCombatSessionError(`Combat template ${action.id} differs from its actor binding`);
          }
        } else if (canonicalStringify(template) !== canonicalStringify(action)) {
          throw new SheetCombatSessionError(`Combat template ${action.id} differs from its runnable action`);
        }
        return template;
      }),
  ]));
  const sharedActions = new Map<string, RuleActionDefinition>();
  for (const { character } of seeds) {
    for (const action of actionsByActor[character.id]) {
      const previous = sharedActions.get(action.id);
      if (!previous) {
        sharedActions.set(action.id, action);
      } else if (canonicalStringify(previous) !== canonicalStringify(action)) {
        throw new SheetCombatSessionError(`Conflicting combat action ${action.id}`);
      }
    }
  }
  const actions = [...sharedActions.values()];
  const catalog = buildCatalog(actions);
  const catalogActions = [...(catalog.listActions?.() ?? [])];
  const ruleset = liveRuleset(input.source.canonical.world.ruleset);
  const world = mergeSheetCombatParticipantWorlds({
    seeds,
    sceneActors: input.sceneActors,
    ruleset,
    worldId: `sheet-combat:${input.source.character.id}`,
    sceneMode: input.sceneMode ?? 'encounter',
  });
  const session = {
    sourceCharacterId: input.source.character.id,
    participantRevisions: Object.fromEntries(seeds.map(({ character }) => [
      character.id,
      requireRuntimeRevision(character),
    ])),
    catalogActions: clone(catalogActions),
    certifiedActionIdsByActor: Object.fromEntries(Object.entries(actionsByActor).map(
      ([actorId, actorActions]) => [actorId, actorActions.map((action) => action.id).sort()],
    )),
    resourceBindingsByActor: Object.fromEntries(seeds.map(({ character, canonical }) => [
      character.id,
      clone(canonical.resourceBindings),
    ])),
    world,
    catalog,
    catalogAuthority: 'live' as const,
  };
  const liveSession = {
    ...session,
    catalogManifestHash: liveManifestHash(session.catalogActions, session.certifiedActionIdsByActor, session.world),
  };
  assertLiveSheetCombatSession(liveSession);
  return liveSession;
}

function acceptedTransition(
  base: SheetCombatSession,
  command: GameCommand,
  rng: () => number,
): SheetCombatTransition {
  if (!canonicalUuid(command.commandId)) {
    throw new SheetCombatSessionError('Runtime command id must be a canonical UUID');
  }
  const session = new InMemoryRulesSession(base.world, base.catalog, {
    rng,
    clock: createLogicalClock(base.world.logicalClock),
    nextId: createSequentialIdFactory(`sheet-combat:${command.commandId}`),
  });
  const result = session.dispatch(command);
  if (result.status === 'rejected') {
    throw new SheetCombatSessionError(`${result.code}: ${result.message}`);
  }
  return {
    commandId: command.commandId,
    base,
    nextWorld: session.getState(),
    events: session.getEvents(),
  };
}

function requireSingleWeaponTarget(input: {
  world: WorldState;
  actorId: string;
  action: RuleActionDefinition;
  primitive:
    | typeof UNARMED_STRIKE_PRIMITIVE
    | typeof WEAPON_ATTACK_PRIMITIVE
    | typeof LIGHT_WEAPON_EXTRA_ATTACK_PRIMITIVE;
  declaration: SheetCanonicalCommandInput;
}): { targetActorId: string; facts: NonNullable<SheetCanonicalCommandInput['factsByTarget']>[string] } {
  const validated = buildSheetCanonicalCommand({
    world: input.world,
    actorId: input.actorId,
    action: input.action,
    primitiveType: input.primitive,
    commandId: 'validation',
    declaration: input.declaration,
  });
  if (validated.type !== 'UseAction'
    || input.declaration.targetIds.length !== 1
    || input.declaration.spell
    || input.declaration.pactBlade
    || input.declaration.worldInput
    || input.declaration.scenarioObjects?.length) {
    throw new SheetCombatSessionError(
      `${input.action.id} requires exactly one actor target and no spell/world declaration`,
    );
  }
  const targetActorId = input.declaration.targetIds[0];
  const facts = input.declaration.factsByTarget?.[targetActorId];
  if (!facts) throw new SheetCombatSessionError(`Missing explicit weapon facts for ${targetActorId}`);
  return { targetActorId, facts: clone(facts) };
}

function unarmedStrikeOption(
  declaration: SheetCanonicalCommandInput,
): 'damage' | 'grapple' | 'shove' {
  const raw = declaration.choices?.[UNARMED_STRIKE_CHOICE_ID];
  const selected = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  if (selected.length !== 1
    || (selected[0] !== 'damage' && selected[0] !== 'grapple' && selected[0] !== 'shove')) {
    throw new SheetCombatSessionError(
      `Unarmed Strike requires exactly one ${UNARMED_STRIKE_CHOICE_ID} choice`,
    );
  }
  return selected[0];
}

function acceptedUnarmedTransition(input: {
  base: SheetCombatSession;
  actorId: string;
  action: RuleActionDefinition;
  declaration: SheetCanonicalCommandInput;
  commandId: string;
  rng: () => number;
}): SheetCombatTransition {
  if (!canonicalUuid(input.commandId)) {
    throw new SheetCombatSessionError('Runtime command id must be a canonical UUID');
  }
  const { targetActorId, facts } = requireSingleWeaponTarget({
    world: input.base.world,
    actorId: input.actorId,
    action: input.action,
    primitive: UNARMED_STRIKE_PRIMITIVE,
    declaration: input.declaration,
  });
  const option = unarmedStrikeOption(input.declaration);
  const session = new InMemoryRulesSession(input.base.world, input.base.catalog, {
    rng: input.rng,
    clock: createLogicalClock(input.base.world.logicalClock),
    nextId: createSequentialIdFactory(`sheet-combat:${input.commandId}`),
  });
  const dispatch = (command: GameCommand): void => {
    const result = session.dispatch(command);
    if (result.status === 'rejected') {
      throw new SheetCombatSessionError(`${result.code}: ${result.message}`);
    }
  };
  let open = Object.values(session.getState().attackActions).filter((entry) => (
    entry.actorId === input.actorId && entry.status === 'open'
  ));
  if (!open.length) {
    const current = session.getState();
    dispatch({
      schemaVersion: 1,
      type: 'BeginAttackAction',
      commandId: `${input.commandId}:begin-attack`,
      expectedRevision: current.revision,
      rulesetContentHash: current.ruleset.contentHash,
      actorId: input.actorId,
      afterBegin:{type:'PerformUnarmedStrike',targetActorId,option,facts},
    });
    return {commandId:input.commandId,base:input.base,nextWorld:session.getState(),events:session.getEvents()};
  }
  if(session.getState().pendingResolution?.type==='action_cost_policy')return {commandId:input.commandId,base:input.base,nextWorld:session.getState(),events:session.getEvents()};
  if (open.length !== 1) {
    throw new SheetCombatSessionError(
      `Unarmed Strike requires exactly one open Attack ledger; got ${open.length}`,
    );
  }
  const current = session.getState();
  dispatch({
    schemaVersion: 1,
    type: 'PerformUnarmedStrike',
    commandId: input.commandId,
    expectedRevision: current.revision,
    rulesetContentHash: current.ruleset.contentHash,
    actorId: input.actorId,
    attackActionId: open[0].id,
    targetActorId,
    option,
    facts,
  });
  return {
    commandId: input.commandId,
    base: input.base,
    nextWorld: session.getState(),
    events: session.getEvents(),
  };
}

function currentEncounterTurnKey(world: WorldState, actorId: string): string | null {
  return world.scene.mode === 'encounter'
    ? `encounter:${world.scene.round}:${world.scene.activeIndex}:${actorId}`
    : null;
}

function qualifyingLightAttackActionId(world: WorldState, actorId: string): string {
  const turnKey = currentEncounterTurnKey(world, actorId);
  if (!turnKey) {
    throw new SheetCombatSessionError(
      'The sheet Light-extra-attack bridge requires an ordered encounter turn',
    );
  }
  const firedThisTurn = world.actors[actorId]?.runtime.firedThisTurn ?? [];
  const candidates = Object.values(world.attackActions).filter((entry) => (
    entry.actorId === actorId
    && entry.turnKey === turnKey
    && entry.status === 'completed'
    && !entry.blockedByResolutionId
    && entry.sequence.attacksRemaining === 0
    && entry.sequence.entries.some((attack) => attack.kind === 'weapon_attack')
    && !firedThisTurn.includes(lightWeaponExtraAttackUseKey(entry.id))
  )).sort((left, right) => right.startedAtRevision - left.startedAtRevision);
  if (!candidates.length) {
    throw new SheetCombatSessionError(
      'Light extra attack requires an unused completed qualifying Attack ledger',
    );
  }
  return candidates[0].id;
}

function acceptedWeaponTransition(input: {
  base: SheetCombatSession;
  actorId: string;
  action: RuleActionDefinition;
  primitive: typeof WEAPON_ATTACK_PRIMITIVE | typeof LIGHT_WEAPON_EXTRA_ATTACK_PRIMITIVE;
  declaration: SheetCanonicalCommandInput;
  commandId: string;
  rng: () => number;
}): SheetCombatTransition {
  if (!canonicalUuid(input.commandId)) {
    throw new SheetCombatSessionError('Runtime command id must be a canonical UUID');
  }
  const actor = input.base.world.actors[input.actorId];
  const handSlot = input.primitive === WEAPON_ATTACK_PRIMITIVE ? 'main_hand' : 'off_hand';
  const weaponCardId = actor.runtime.equipment[handSlot];
  if (!weaponCardId) {
    throw new SheetCombatSessionError(`${input.action.id} requires a weapon in ${handSlot}`);
  }
  const cards = new Map([
    ...(actor.character.knownCards ?? []),
    ...(actor.character.equippedCards ?? []),
  ].map((card) => [card.id, card] as const));
  let boundAction: RuleActionDefinition;
  try {
    const mechanics = bindEquippedWeaponActionContext(
      input.action.mechanics,
      actor.runtime.equipment,
      cards,
    );
    boundAction = {
      ...input.action,
      mechanics,
      targeting: compileDeclaredMechanicsTargeting(mechanics),
    };
  } catch (error) {
    throw new SheetCombatSessionError(
      `Cannot bind weapon action ${input.action.id}: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
  }
  const { targetActorId, facts } = requireSingleWeaponTarget({
    world: input.base.world,
    actorId: input.actorId,
    action: boundAction,
    primitive: input.primitive,
    declaration: input.declaration,
  });
  const session = new InMemoryRulesSession(input.base.world, input.base.catalog, {
    rng: input.rng,
    clock: createLogicalClock(input.base.world.logicalClock),
    nextId: createSequentialIdFactory(`sheet-combat:${input.commandId}`),
  });
  const dispatch = (command: GameCommand): void => {
    const result = session.dispatch(command);
    if (result.status === 'rejected') {
      throw new SheetCombatSessionError(`${result.code}: ${result.message}`);
    }
  };

  if (input.primitive === WEAPON_ATTACK_PRIMITIVE) {
    let open = Object.values(session.getState().attackActions).filter((entry) => (
      entry.actorId === input.actorId && entry.status === 'open'
    ));
    if (!open.length) {
      const current = session.getState();
      dispatch({
        schemaVersion: 1,
        type: 'BeginAttackAction',
        commandId: `${input.commandId}:begin-attack`,
        expectedRevision: current.revision,
        rulesetContentHash: current.ruleset.contentHash,
        actorId: input.actorId,
        declaredActionId: input.action.id,
        afterBegin:{type:'PerformWeaponAttack',declaredActionId:input.action.id,weaponCardId,targetActorId,facts,
          ...(input.declaration.protectionCandidates?{protectionCandidates:clone(input.declaration.protectionCandidates)}:{}),
          ...(input.declaration.choices?{choices:clone(input.declaration.choices)}:{})},
      });
      return {commandId:input.commandId,base:input.base,nextWorld:session.getState(),events:session.getEvents()};
    }
    if(session.getState().pendingResolution?.type==='action_cost_policy')return {commandId:input.commandId,base:input.base,nextWorld:session.getState(),events:session.getEvents()};
    if (open.length !== 1) {
      throw new SheetCombatSessionError(
        `Weapon attack requires exactly one open Attack ledger; got ${open.length}`,
      );
    }
    const current = session.getState();
    dispatch({
      schemaVersion: 1,
      type: 'PerformWeaponAttack',
      commandId: input.commandId,
      expectedRevision: current.revision,
      rulesetContentHash: current.ruleset.contentHash,
      actorId: input.actorId,
      attackActionId: open[0].id,
      declaredActionId: input.action.id,
      weaponCardId,
      targetActorId,
      facts,
      ...(input.declaration.protectionCandidates
        ? { protectionCandidates: clone(input.declaration.protectionCandidates) }
        : {}),
      ...(input.declaration.choices ? { choices: clone(input.declaration.choices) } : {}),
    });
  } else {
    const current = session.getState();
    dispatch({
      schemaVersion: 1,
      type: 'PerformLightWeaponExtraAttack',
      commandId: input.commandId,
      expectedRevision: current.revision,
      rulesetContentHash: current.ruleset.contentHash,
      actorId: input.actorId,
      attackActionId: qualifyingLightAttackActionId(current, input.actorId),
      declaredActionId: input.action.id,
      weaponCardId,
      targetActorId,
      facts,
      ...(input.declaration.protectionCandidates
        ? { protectionCandidates: clone(input.declaration.protectionCandidates) }
        : {}),
      ...(input.declaration.choices ? { choices: clone(input.declaration.choices) } : {}),
    });
  }
  return {
    commandId: input.commandId,
    base: input.base,
    nextWorld: session.getState(),
    events: session.getEvents(),
  };
}

export function executeSheetCombatAction(input: {
  session: SheetCombatSession;
  actorId?: string;
  actionId: string;
  declaration: SheetCanonicalCommandInput;
  commandId: string;
  rng: () => number;
}): SheetCombatTransition {
  if (input.session.world.pendingResolution) {
    throw new SheetCombatSessionError('The pending combat decision must be resolved first');
  }
  const action = input.session.catalog.getAction(input.actionId);
  if (!action) throw new SheetCombatSessionError(`Combat catalog misses ${input.actionId}`);
  const actorId = input.actorId ?? input.session.sourceCharacterId;
  if (!input.session.world.actors[actorId]) {
    throw new SheetCombatSessionError(`Combat world misses acting participant ${actorId}`);
  }
  if (!input.session.certifiedActionIdsByActor[actorId]?.includes(input.actionId)) {
    throw new SheetCombatSessionError(
      `${actorId} is not certified to execute combat action ${input.actionId}`,
    );
  }
  const primitive = primitiveType(action);
  const staged = stageSheetScenarioObjects(
    input.session.world,
    input.declaration.scenarioObjects,
  );
  const stagedSession: SheetCombatSession = { ...input.session, world: staged };
  if (primitive === WEAPON_ATTACK_PRIMITIVE
    || primitive === LIGHT_WEAPON_EXTRA_ATTACK_PRIMITIVE) {
    return acceptedWeaponTransition({
      base: stagedSession,
      actorId,
      action,
      primitive,
      declaration: input.declaration,
      commandId: input.commandId,
      rng: input.rng,
    });
  }
  if (primitive === UNARMED_STRIKE_PRIMITIVE) {
    return acceptedUnarmedTransition({
      base: stagedSession,
      actorId,
      action,
      declaration: input.declaration,
      commandId: input.commandId,
      rng: input.rng,
    });
  }
  const command = buildSheetCanonicalCommand({
    world: staged,
    actorId,
    action,
    primitiveType: primitive,
    commandId: input.commandId,
    declaration: input.declaration,
  });
  return acceptedTransition(stagedSession, command, input.rng);
}

export function resolveSheetCombatDecision(input: {
  session: SheetCombatSession;
  commandId: string;
  response: DecisionResponse;
  rng: () => number;
}): SheetCombatTransition {
  const pending = input.session.world.pendingResolution;
  if (!pending) throw new SheetCombatSessionError('There is no pending combat decision');
  const actorId = pending.request.actorId;
  const command: GameCommand = {
    schemaVersion: 1,
    type: 'ResolveDecision',
    commandId: input.commandId,
    expectedRevision: input.session.world.revision,
    rulesetContentHash: input.session.world.ruleset.contentHash,
    actorId,
    resolutionId: pending.id,
    requestId: pending.request.id,
    response: clone(input.response),
  };
  return acceptedTransition(input.session, command, input.rng);
}

export function advanceSheetCombatTurn(input: {
  session: SheetCombatSession;
  commandId: string;
  type: 'EndTurn' | 'StartTurn';
  actorId: string;
}): SheetCombatTransition {
  const command: GameCommand = {
    schemaVersion: 1,
    type: input.type,
    commandId: input.commandId,
    expectedRevision: input.session.world.revision,
    rulesetContentHash: input.session.world.ruleset.contentHash,
    actorId: input.actorId,
  };
  return acceptedTransition(input.session, command, () => {
    throw new SheetCombatSessionError('Turn transitions cannot consume RNG');
  });
}

function runtimeEvents(
  events: readonly UncommittedRuleEvent[],
  participantIds: ReadonlySet<string>,
): CharacterRuntimeCommandEvent[] {
  const rows: CharacterRuntimeCommandEvent[] = [];
  for (const envelope of events) {
    if (envelope.payload.type !== 'EngineEventRecorded') continue;
    const recipients = new Set([
      envelope.payload.actorId,
      ...envelope.payload.targetIds,
    ]);
    for (const characterId of [...recipients].sort()) {
      if (!participantIds.has(characterId)) continue;
      const payload = clone(envelope.payload.event) as EngineEvent;
      rows.push({ character_id: characterId, type: payload.type, payload });
    }
  }
  return rows;
}

export function sheetCombatEngineEvents(
  events: readonly UncommittedRuleEvent[],
): EngineEvent[] {
  return events.flatMap((event) => (
    event.payload.type === 'EngineEventRecorded'
      ? [clone(event.payload.event) as EngineEvent]
      : []
  ));
}

function runtimePatch(input: {
  character: ForgeCharacter;
  runtime: RuntimeState;
  committedSession: SheetCombatSession;
  resourceBindings: SheetCanonicalResourceBindings;
}) {
  const projection = projectSheetCanonicalPersistence({
    runtime: input.runtime,
    currency: input.character.currency,
    resourceBindings: input.resourceBindings,
  });
  const turnState = writeSheetCombatSession(writeRulesEngineRuntimeTurnState(
    input.character.turn_state,
    projection.runtime,
  ), input.committedSession);
  const inventoryItems = runtimeInventoryPayload(projection.runtime);
  const persistedInventory = input.character.inventory_items ?? [];
  const inventoryChanged = canonicalStringify(inventoryItems)
    !== canonicalStringify(persistedInventory);
  return {
    current_hp: projection.runtime.hp.current,
    ...(canonicalStringify(projection.runtime.equipment)!==canonicalStringify(input.character.equipment??{})?{equipment:clone(projection.runtime.equipment)}:{}),
    ...(inventoryChanged ? { inventory_items: inventoryItems } : {}),
    resources: clone(projection.runtime.resources),
    max_resources: clone(projection.runtime.maxResources),
    active_effects: clone(projection.runtime.activeEffects),
    turn_state: turnState,
    ...(projection.currency ? { currency: projection.currency } : {}),
  };
}

export function prepareSheetCombatCommit(input: {
  transition: SheetCombatTransition;
  characters: Readonly<Record<string, ForgeCharacter>>;
}): PreparedSheetCombatCommit {
  const ids = Object.keys(input.transition.base.participantRevisions).sort();
  const nextRevisions = Object.fromEntries(ids.map((id) => [
    id,
    input.transition.base.participantRevisions[id] + 1,
  ]));
  const committedSession = sessionFromEnvelope({
    schemaVersion: SHEET_COMBAT_SESSION_SCHEMA_VERSION,
    continuationOwnerCharacterId: input.transition.base.sourceCharacterId,
    sourceCharacterId: input.transition.base.sourceCharacterId,
    participantRevisions: nextRevisions,
    catalogActions: clone([...input.transition.base.catalogActions]),
    certifiedActionIdsByActor: cloneActorActionIds(
      input.transition.base.certifiedActionIdsByActor,
    ),
    catalogAuthority: input.transition.base.catalogAuthority,
    catalogManifestHash: input.transition.base.catalogManifestHash,
    resourceBindingsByActor: clone(input.transition.base.resourceBindingsByActor),
    world: clone(input.transition.nextWorld),
  });
  const participants = ids.map((characterId) => {
    const character = input.characters[characterId];
    const actor = input.transition.nextWorld.actors[characterId];
    if (!character || !actor) {
      throw new SheetCombatSessionError(`Combat commit misses participant ${characterId}`);
    }
    const expected = input.transition.base.participantRevisions[characterId];
    if (requireRuntimeRevision(character) !== expected) {
      throw new SheetCombatSessionError(
        `${characterId} runtime revision changed; rebuild the command from fresh sheets`,
      );
    }
    return {
      character_id: characterId,
      expected_runtime_revision: expected,
      patch: runtimePatch({
        character,
        runtime: actor.runtime,
        committedSession,
        resourceBindings: input.transition.base.resourceBindingsByActor[characterId] ?? {},
      }),
    };
  });
  const ruleset = input.transition.nextWorld.ruleset;
  return {
    committedSession,
    request: {
      command_id: input.transition.commandId,
      ruleset_ref: {
        system_id: ruleset.systemId,
        release_id: ruleset.releaseId,
        content_hash: ruleset.contentHash,
        errata_version: ruleset.errataVersion,
      },
      participants,
      events: runtimeEvents(input.transition.events, new Set(ids)),
    },
  };
}

export async function commitPreparedSheetCombat(
  store: SheetRuntimeCommandStore,
  prepared: PreparedSheetCombatCommit,
): Promise<CharacterRuntimeCommandResponse> {
  return store.commit(clone(prepared.request));
}

/** Receipt proof only. A replay caller must refetch current participants before updating UI. */
export function acceptedSheetCombatCharacters(
  prepared: PreparedSheetCombatCommit,
  response: CharacterRuntimeCommandResponse,
): Record<string, ForgeCharacter> {
  try {
    return acceptedRuntimeCommandReceipt(prepared.request, response);
  } catch (cause) {
    throw new SheetCombatSessionError(
      cause instanceof Error ? cause.message : String(cause),
    );
  }
}
