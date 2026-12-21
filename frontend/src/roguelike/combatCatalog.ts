import type {Action, Background, Card, CharacterClass, Feat, PassiveEffect, Race, ResourceDefinition, Spell, Variable} from '../types';
import type {ForgeCharacter} from '../character/types';
import type {SheetCombatParticipantSeed} from '../character/sheetCombatSession';
import {createAssemblyRuntime} from '../character/assemblyFactory';
import {createSheetCombatRuntime} from '../character/sheetCombatRuntimeFactory';
import {createRegistry} from '../engine/registry';
import {weaponMasteryPrimitive} from '../engine/weaponMastery2024';
import {canonicalSha256Sync} from '../rules-core/determinism';

export interface CombatCatalogEntities {
  race: Race; class: CharacterClass; background: Background; feat: Feat;
  effect: PassiveEffect; action: Action; spell: Spell; card: Card; resource: ResourceDefinition;
}
export type CombatCatalogKind = keyof CombatCatalogEntities;
export interface FrozenCombatCatalog {
  schemaVersion: 1;
  entities: {[K in CombatCatalogKind]: CombatCatalogEntities[K][]};
  variables: Variable[];
  variablesComplete: boolean;
  completeEffectTypes: string[];
}
export type CombatCatalogNeed =
  | {kind: 'entity'; entityType: CombatCatalogKind; reference: string}
  | {kind: 'effect_type'; effectType: string}
  | {kind: 'variables'};
export interface CombatCatalogSelection {
  version: 1;
  entities: {entityType: CombatCatalogKind; id: string}[];
  effectTypes: string[];
  variables: boolean;
  reads: CombatCatalogNeed[];
}
export type PreparedCombatParticipant =
  | {status: 'needs_content'; needs: CombatCatalogNeed[]}
  | {status: 'ready'; participant: SheetCombatParticipantSeed; contentManifestHash: string; catalogSelection?: CombatCatalogSelection};

/** A read-only, per-build resolver. Missing declarations survive the ordinary
 * assembler's optional-load catches and must be fulfilled before a worker can
 * accept the build. No request can fall through to a live HTTP catalog. */
export async function prepareRoguelikeCombatParticipant(
  character: ForgeCharacter,
  catalog: FrozenCombatCatalog,
  basicActionIds: readonly string[],
  options: {consumedCatalog?: boolean; linkedEncounter?: boolean} = {},
): Promise<PreparedCombatParticipant> {
  if (catalog.schemaVersion !== 1) throw new Error('Несовместимая версия каталога боя');
  const needs = new Map<string, CombatCatalogNeed>();
  const need = (entry: CombatCatalogNeed) => {needs.set(canonicalSha256Sync(entry), entry);};
  const reads = new Map<string, CombatCatalogNeed>(), consumed = new Map<string, {entityType: CombatCatalogKind; id: string}>();
  const effectTypes = new Set<string>(); let variablesRead = false;
  const read = (entry: CombatCatalogNeed) => {if (options.consumedCatalog) reads.set(canonicalSha256Sync(entry), entry);};
  const consume = (kind: CombatCatalogKind, row: {id: string}) => {if (options.consumedCatalog) consumed.set(`${kind}/${row.id}`, {entityType: kind, id: row.id});};
  const indexes = new Map<CombatCatalogKind, Map<string, unknown>>();
  const spellAliases = new Map<string, Spell | null>();
  let ambiguousReference: Error | undefined;
  const englishSlug = (nameEn: unknown) => {
    if (typeof nameEn !== 'string' || !nameEn.trim()) return null;
    return nameEn.toLowerCase().replace(/'/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || null;
  };
  for (const kind of Object.keys(catalog.entities) as CombatCatalogKind[]) {
    const index = new Map<string, unknown>();
    for (const entity of catalog.entities[kind]) {
      const row = entity as unknown as Record<string, unknown>;
      if (kind === 'spell') {
        const alias = englishSlug(row.name_en);
        if (alias) spellAliases.set(alias, spellAliases.has(alias) && spellAliases.get(alias) !== entity ? null : entity as Spell);
      }
      // Stable references (including resource_id) always win over display aliases.
      for (const reference of [row.id, row.card_number, row.resource_id]) {
        if (typeof reference !== 'string' || !reference) continue;
        if (index.has(reference) && index.get(reference) !== entity) throw new Error(`Неоднозначная ссылка каталога: ${kind}/${reference}`);
        index.set(reference, entity);
      }
    }
    indexes.set(kind, index);
  }
  const get = async <K extends CombatCatalogKind>(kind: K, reference: string): Promise<CombatCatalogEntities[K]> => {
    read({kind: 'entity', entityType: kind, reference});
    let entity = indexes.get(kind)?.get(reference);
    if (!entity && kind === 'spell') {
      const alias = spellAliases.get(reference.trim().toLowerCase());
      if (alias === null) {
        // Assembly tolerates some missing optional loads; ambiguity must still
        // reject the worker build rather than silently omit a spell.
        ambiguousReference = new Error(`Неоднозначная ссылка каталога: spell/${reference}`);
        throw ambiguousReference;
      }
      entity = alias;
    }
    if (!entity) {
      need({kind: 'entity', entityType: kind, reference});
      throw new Error(`Каталог не содержит ${kind}/${reference}`);
    }
    consume(kind, entity as {id: string});
    return structuredClone(entity) as CombatCatalogEntities[K];
  };
  const listEffects = async (effectType: string) => {
    read({kind: 'effect_type', effectType}); effectTypes.add(effectType);
    if (!catalog.completeEffectTypes.includes(effectType)) need({kind: 'effect_type', effectType});
    const rows = catalog.entities.effect.filter((entry) => entry.type === effectType);
    for (const row of rows) consume('effect', row);
    return structuredClone(rows);
  };
  const effectsApi = {getEffect: (id: string) => get('effect', id),
    getEffects: async (params?: {type?: string}) => {
      if (!params?.type) throw new Error('Каталог требует явный тип эффекта');
      const effects = await listEffects(params.type);
      return {effects, total: effects.length, page: 1, limit: effects.length};
    }};
  const actionsApi = {getAction: (id: string) => get('action', id)};
  const assembly = createAssemblyRuntime({
    racesApi: {getRace: id => get('race', id)}, classesApi: {getClass: id => get('class', id)},
    backgroundsApi: {getBackground: id => get('background', id)}, featsApi: {getFeat: id => get('feat', id)},
    effectsApi, actionsApi, spellsApi: {getSpell: id => get('spell', id)},
    resourcesApi: {getResource: id => get('resource', id)},
    variablesApi: {getVariables: async () => {
      read({kind: 'variables'}); variablesRead = true;
      if (!catalog.variablesComplete) need({kind: 'variables'});
      return {variables: structuredClone(catalog.variables), total: catalog.variables.length, page: 1, limit: catalog.variables.length};
    }},
    entityRegistry: createRegistry({resolveEffect: id => get('effect', id), resolveAction: id => get('action', id),
      resolveFeat: id => get('feat', id), resolveSpell: id => get('spell', id)}),
  });
  const sheet = createSheetCombatRuntime({actionsApi, effectsApi,
    spellsApi: {getSpell: id => get('spell', id)},
    cardsApi: {getCard: id => get('card', id)}, loadAssembly: assembly.loadAssembly,
    loadMasteryEffectsStrict: async () => {
      const effects = await listEffects('Эффект мастерства');
      if (!effects.length || effects.some((effect) => !weaponMasteryPrimitive(effect.mechanics))) {
        throw new Error('Неполный каталог искусностей оружия');
      }
      return effects;
    },
  });
  try {
    const basicActions = await Promise.all(basicActionIds.map(id => get('action', id)));
    const load = options.linkedEncounter ? sheet.loadSheetCanonicalParticipant : sheet.loadSheetCombatParticipant;
    const participant = await load({character: structuredClone(character), basicActions,
      // Candidate cache entries may contain formerly owned cards. Hydration is
      // the canonical source of carried/bound cards; a cache is not inventory.
      cards: new Map((options.consumedCatalog ? [] : catalog.entities.card).map(card => [card.id, card]))});
    if (ambiguousReference) throw ambiguousReference;
    if (needs.size) return {status: 'needs_content', needs: [...needs.values()]};
    if (!options.consumedCatalog) return {status: 'ready', participant, contentManifestHash: canonicalSha256Sync(catalog)};
    const catalogSelection: CombatCatalogSelection = {version: 1, entities: [...consumed.values()].sort((a, b) => `${a.entityType}/${a.id}`.localeCompare(`${b.entityType}/${b.id}`)),
      effectTypes: [...effectTypes].sort(), variables: variablesRead,
      reads: [...reads].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value)};
    const selected = {...catalog, entities: Object.fromEntries(Object.entries(catalog.entities).map(([kind, rows]) => [kind,
      rows.filter(row => consumed.has(`${kind}/${row.id}`)).sort((a, b) => a.id.localeCompare(b.id))])),
      completeEffectTypes: catalogSelection.effectTypes, variables: variablesRead ? catalog.variables : [], variablesComplete: variablesRead};
    return {status: 'ready', participant, contentManifestHash: canonicalSha256Sync(selected), catalogSelection};
  } catch (error) {
    if (ambiguousReference) throw ambiguousReference;
    if (needs.size) return {status: 'needs_content', needs: [...needs.values()]};
    throw error;
  }
}
