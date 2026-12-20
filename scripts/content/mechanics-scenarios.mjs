import assert from 'node:assert/strict';

// Bundled by loadEngine in mechanics-audit. The records passed in are the
// catalog rows for that audit, never the character or live combat databases.
export const engineExports = `
  export {handleCommand} from './src/rules-core/handler';
  export {createWorld} from './src/rules-core/domain';
  export {foldEvents} from './src/rules-core/reducer';
  export {createSequentialIdFactory} from './src/rules-core/determinism';
  export {targetSlotBounds} from './src/rules-core/actionTargeting';
  export {buildMaterializedRuntimeEffectRegistry} from './src/canon/materializedRuntimeEffects';
  export {materializeOwnedSummon, reconcileOwnedSummons} from './src/solo-combat/ownedSummons';
`;

const reload = value => JSON.parse(JSON.stringify(value));
const slot = level => 'spell_slot_' + level;
const levels = [1, 5, 11, 17];
const hp = 600;
const focus = {
  id:'audit-focus', name:'Концентрация', kind:'spell', spell:{level:0}, concentration:true,
  sourceEntityIds:['audit-focus'],
  targeting:{minTargets:0, maxTargets:0, rangeFt:0, requiresLineOfSight:false, allowedRelations:[]},
  mechanics:{
    activation:{mode:'active', cost:[]},
    targeting:{domain:'world', shape:'single', actor_targets:false, range_ft:0,
      min_targets:0, max_targets:0, allowed_relations:[], requires_line_of_sight:false},
    effects:[{resolution:'auto', who:'self', result:[{kind:'narrative', description:'Концентрация'}]}],
  },
};

function lookup(index, type, ref) {
  const matches = index.byReference.get(ref)?.filter(record => record.type === type);
  assert.equal(matches?.length, 1);
  return matches[0].entity;
}

function effectRegistry(engine, index, mechanics) {
  const entries = new Map();
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (value.kind === 'grant_effect') {
      for (const ref of value.values ?? [value.value]) {
        const row = lookup(index, 'effects', ref);
        if (!entries.has(row.id)) {
          entries.set(row.id, row);
          visit(row.mechanics);
        }
      }
    }
    for (const child of Object.values(value)) visit(child);
  }
  visit(mechanics.effects);
  return engine.buildMaterializedRuntimeEffectRegistry([...entries.values()]);
}

function fixture({engine, action, index, level, targetIds, wounded}) {
  const pools = {action:1, bonus_action:1};
  for (let i = 1; i <= 9; i++) pools[slot(i)] = 1;
  function actor(id) {
    return {
      id, name:id, kind:'playerCharacter', controllerId:id, ac:10, capabilities:{actionIds:[]},
      character:{level, profBonus:3, creatureType:id === 'hero' ? 'humanoid'
        : /^creature_type:(\w+)$/.exec(action.mechanics.targeting.filter)?.[1] ?? 'humanoid', spellcastingMod:3,
        abilityMods:{str:0, dex:0, con:0, int:3, wis:0, cha:0}},
      runtime:{hp:{max:hp, current:wounded && id !== 'hero' ? hp - 1 : hp, temp:0},
        resources:{...pools}, maxResources:{...pools}, equipment:{}, inventory:[], activeEffects:[]},
    };
  }
  let source = action;
  if (action.mechanics.variant_of_spell_id) {
    const parent = lookup(index, 'spells', action.mechanics.variant_of_spell_id);
    source = engine.projectRuleAction({...parent, mechanics:engine.materializeCatalogActionMechanics(parent.mechanics, parent.id, true)});
  }
  const hero = actor('hero');
  hero.grantedEffects = effectRegistry(engine, index, action.mechanics);
  hero.capabilities.actionIds = [source.id, focus.id];
  hero.spellcastingAccess = {
    grants:[source, focus].map(spell => ({
      grantId:spell.id, actionId:spell.id, sourceId:'class:audit', access:'known',
      level:spell.spell.level, spellcastingAbility:'int',
      ...(spell.spell.level && {slotResource:slot(spell.spell.level)}),
    })),
    preparedSources:{},
  };
  const initial = engine.createWorld({
    id:'audit', actors:[hero, ...targetIds.map(actor)],
    ruleset:{systemId:'dnd5e-2024', releaseId:'audit', contentHash:'audit', errataVersion:'2024'},
  });
  const catalog = {getAction:id => [action, source, focus].find(spell => spell.id === id)};
  return {initial, catalog, source, pools};
}

// Replay each event batch from its JSON representation, including states with
// a pending save. Retrying an accepted command must not request another die.
function executor(engine, catalog, face) {
  let remaining = 1000;
  const noRoll = () => { throw Error('Unexpected random draw'); };
  const rng = Object.assign(() => noRoll(), {rollDie(sides) {
    assert.ok(remaining-- > 0 && sides >= 3);
    return sides === 20 ? face : 3;
  }});
  const env = {rng, clock:() => 1, nextId:engine.createSequentialIdFactory('audit')};
  function rejected(state, command, code) {
    const copy = reload(state);
    const result = engine.handleCommand(copy, command, catalog, {...env, rng:Object.assign(noRoll, {rollDie:noRoll})});
    assert.equal(result.status, 'rejected');
    assert.equal(result.code, code);
    assert.deepEqual(reload(result.state), reload(state));
  }
  function execute(state, command) {
    const result = engine.handleCommand(reload(state), command, catalog, env);
    assert.equal(result.status, 'accepted', result.code);
    const world = reload(engine.foldEvents(reload(state), reload(result.events)));
    assert.deepEqual(world, reload(result.nextState));
    rejected(world, reload(command), 'DuplicateCommand');
    return {world, events:result.events.map(event => event.payload)};
  }
  return {execute, rejected};
}

function cast(action, grantId, castLevel, targetIds, revision = 0) {
  const {allowedRelations, requiresWilling} = action.targeting;
  const allied = allowedRelations.includes('ally') && (requiresWilling || !allowedRelations.includes('enemy'));
  const facts = {factsSource:'scenario', boardRevision:1, distanceFt:5, lineOfSight:true, cover:'none',
    relation:allied ? 'ally' : 'enemy', willing:true};
  if (action.mechanics.targeting.shape === 'area' && action.targeting.rangeFt === 0) {
    facts.areaDelivery = {distanceFt:0, lineOfSight:true, cover:'none'};
  }
  const command = {
    type:'UseAction', schemaVersion:1, commandId:'cast-' + revision, expectedRevision:revision,
    rulesetContentHash:'audit', actorId:'hero', actionId:action.id, targetIds,
    factsByTarget:Object.fromEntries(targetIds.map(id => [id, facts])),
    spell:{baseLevel:action.spell.level, castLevel, grantId, mode:'normal'},
  };
  if (['area_object_push','burning_hands_objects'].includes(action.mechanics.primitive?.type)) {
    command.worldInput = {type:'area_objects', factsByObject:{}};
  }
  return command;
}

function resolve(context) {
  const {engine, action, level, face, castLevel} = context;
  const {minTargets, maxTargets} = engine.targetSlotBounds(action, castLevel, level);
  const targeting = action.mechanics.targeting;
  const tier = targeting.target_slots_by_character_level;
  const step = targeting.additional_target_slots_per_spell_slot_above_base;
  if (tier) {
    const slots = tier[Math.max(...Object.keys(tier).map(Number).filter(n => n <= level))];
    assert.equal(maxTargets, slots);
    assert.equal(minTargets, slots);
  }
  if (step) {
    const extra = (castLevel - context.entity.level) * step;
    const min = targeting.min_targets ?? action.targeting.minTargets;
    const max = targeting.max_targets ?? action.targeting.maxTargets;
    assert.equal(maxTargets, max + extra);
    assert.equal(minTargets, min + (min === max ? extra : 0));
  }
  const count = tier || step ? maxTargets : Math.max(minTargets, context.summon ? 0 : 1);
  assert.ok(Number.isInteger(count) && count >= 0 && count <= 16);
  const ids = Array.from({length:count + 1}, (_, i) => 't' + i);
  const targetIds = ids.slice(0, count);
  const {initial, catalog, source, pools} = fixture({...context, targetIds:ids});
  const {execute, rejected} = executor(engine, catalog, face);
  if (tier || step) rejected(initial, cast(action, source.id, castLevel, ids), 'InvalidTargets');
  let {world, events} = execute(initial, cast(action, source.id, castLevel, targetIds));
  const pending = new Set(targetIds);
  while (world.pendingResolution?.type === 'target_save') {
    const p = world.pendingResolution;
    assert.ok(pending.delete(p.targetActorId));
    const next = execute(world, {
      type:'ResolveDecision', schemaVersion:1, commandId:'save-' + world.revision,
      expectedRevision:world.revision, rulesetContentHash:'audit', actorId:p.targetActorId,
      resolutionId:p.id, requestId:p.request.id,
      response:{kind:'roll', roll:{mode:'manual', dice:[{sides:20, value:face}]}},
    });
    events.push(...next.events);
    world = next.world;
  }
  assert.ok(!world.pendingResolution);
  const declarations = events.filter(event => event.type === 'ActionDeclared');
  assert.equal(declarations.length, 1);
  const [declared] = declarations;
  assert.deepEqual(declared.targetIds, targetIds);
  assert.equal(declared.spell.castLevel, castLevel);
  assert.deepEqual(declared.spell.payment, castLevel ? {kind:'slot', resource:slot(castLevel)} : {kind:'none'});
  const recorded = events.filter(e => e.type === 'EngineEventRecorded').map(e => e.event);
  const expected = context.entity.mechanics.activation.cost.map(cost =>
    cost.resource === 'spell_slot' ? slot(castLevel) : engine.costKey(cost));
  if (castLevel) assert.ok(expected.includes(slot(castLevel)));
  const spent = recorded.filter(e => e.type === 'resource_spent');
  assert.deepEqual(spent.map(e => e.resource).sort(), expected.sort());
  assert.ok(spent.every(e => e.amount === 1 && e.remaining === 0));
  for (const resource of expected) {
    assert.ok(context.resources.has(resource));
    pools[resource] -= 1;
  }
  assert.deepEqual(world.actors.hero.runtime.resources, pools);
  assert.deepEqual(world.actors[ids.at(-1)].runtime, reload(initial.actors[ids.at(-1)].runtime));
  return {world, targetIds, recorded, execute};
}

// Intentionally limited test oracle for catalog NdM [+ flat] declarations.
// Never used to execute a spell or replace the engine's formula evaluator.
const dice = /^(\d+)d(\d+)(?:\s*\+\s*(\d+|spellcasting))?$/;
function damageExpectation(item, {effect, level, entity, castLevel}, outcome) {
  const [, count, sides, flat] = dice.exec(item.dice);
  let quantity = Number(count);
  if (item.scaling) {
    const [, extra, size] = dice.exec(item.scaling.dice);
    assert.equal(size, sides);
    const steps = item.scaling.per === 'character_level'
      ? levels.filter(n => n <= level).length - 1 : castLevel - entity.level;
    quantity += steps * Number(extra);
  }
  if (outcome === 'crit' && !effect.on_crit) quantity *= 2;
  const total = 3 * quantity + (flat === 'spellcasting' ? 3 : Number(flat ?? 0));
  const amount = outcome === 'success' && item.on_success === 'half' ? Math.floor(total / 2) : total;
  return {type:item.type, quantity, sides:Number(sides), total, amount};
}

function verifyOutcome({recorded, world, targetIds}, context) {
  const {face, effect, wounded} = context;
  const save = effect.resolution === 'save';
  const attack = effect.resolution === 'attack_roll';
  const outcome = save ? (face === 1 ? 'fail' : 'success') : (face === 20 ? 'crit' : 'hit');
  const rolls = recorded.filter(e => e.type === 'roll' && ['save', 'd20'].includes(e.roll.kind));
  assert.equal(rolls.length, save || attack ? targetIds.length : 0);
  for (const {roll} of rolls) {
    assert.equal(roll.kind, save ? 'save' : 'd20');
    assert.equal(roll.outcome, outcome);
    assert.equal(roll.target.type, save ? 'dc' : 'ac');
    assert.equal(roll.target.value, save ? 14 : 10);
    assert.deepEqual(roll.dice, [{sides:20, result:face}]);
  }
  const payload = (save ? effect['on_' + outcome] ?? []
    : attack ? effect['on_' + outcome] ?? effect.on_hit : effect.result);
  const items = payload.filter(item => !item.when || item.when.every(predicate =>
    predicate.kind === 'not' ? !wounded : wounded));
  const damage = items.filter(p => p.kind === 'damage').map(p => damageExpectation(p, context, outcome));
  const actual = recorded.filter(e => e.type === 'damage').map(e => {
    const {dice, total} = e.roll;
    assert.ok(dice.every(die => die.result === 3 && die.sides === dice[0].sides));
    return {type:e.damageType, quantity:dice.length, sides:dice[0].sides, total, amount:e.amount};
  });
  assert.deepEqual(actual, targetIds.flatMap(() => damage));
  const changes = items.filter(item => ['grant_effect','condition','modifier'].includes(item.kind));
  for (const id of targetIds) {
    const runtime = world.actors[id].runtime;
    assert.equal(runtime.hp.current, hp - Number(wounded) - damage.reduce((sum, d) => sum + d.amount, 0));
    const remaining = [...runtime.activeEffects];
    for (const change of changes) {
      const match = remaining.findIndex(e => {
        if (change.kind === 'grant_effect') return e.entityRef?.id === lookup(context.index, 'effects', change.value).id;
        return e.mechanics.kind === change.kind && e.mechanics.value === change.value && e.mechanics.op === change.op;
      });
      assert.notEqual(match, -1);
      remaining.splice(match, 1);
    }
    assert.equal(remaining.length, 0);
  }
}

function checkConcentration({world, execute, targetIds}, {action, entity, engine, castLevel, summon}) {
  const before = world.concentrations.hero;
  assert.equal(before?.actionId, action.id);
  let scene, summonId;
  if (summon) {
    scene = engine.materializeOwnedSummon({
      action, castLevel, ownerActorId:'hero', position:{x:1, y:0},
      state:{world, boardRevision:0, catalogActions:[action], sideByActorId:{hero:'party'},
        tokens:{hero:{actorId:'hero', position:{x:0, y:0}}},
        initiative:[{actorId:'hero', die:10, bonus:0, total:10}]},
    });
    const companion = Object.values(scene.world.actors).find(actor => actor.ownedSummon);
    assert.equal(companion.ownedSummon.ownerActorId, 'hero');
    assert.equal(companion.ownedSummon.sourceActionId, action.id);
    assert.equal(companion.ownedSummon.duration.type, 'concentration');
    summonId = companion.id;
    assert.deepEqual(scene.initiative.map(i => i.actorId), ['hero', summonId]);
    const {hit_points:health, armor_class:armor} = entity.mechanics.primitive;
    assert.equal(companion.runtime.hp.current, health.base + Math.max(0, castLevel - health.scale_from_level) * health.per_spell_level);
    assert.equal(companion.ac, armor.base + castLevel * armor.per_spell_level);
    world = scene.world;
  }
  const next = execute(world, cast(focus, focus.id, 0, [], world.revision));
  assert.ok(next.events.some(e => e.type === 'ConcentrationCleared' && e.reason === 'replaced' && e.concentrationId === before.id));
  assert.equal(next.world.concentrations.hero.actionId, focus.id);
  for (const {actorId, effectId} of before.effectLinks) {
    assert.ok(!next.world.actors[actorId].runtime.activeEffects.some(e => e.id === effectId));
  }
  for (const id of targetIds) {
    for (const e of world.actors[id].runtime.activeEffects) {
      // A multi-round condition still present after replacement deserves review
      // even if the catalog omitted the link. End-of-next-turn riders can persist.
      const duration = e.mechanics.duration;
      if (duration?.concentration || (duration?.type === 'rounds' && duration.amount > 1)) {
        assert.ok(before.effectLinks.some(link => link.actorId === id && link.effectId === e.id));
      }
    }
  }
  if (summon) {
    const after = engine.reconcileOwnedSummons({...scene, world:next.world});
    assert.ok(!after.world.actors[summonId] && !after.tokens[summonId]);
    assert.deepEqual(after.initiative.map(i => i.actorId), ['hero']);
  }
}

function supported(payload) {
  if (payload.when && (!Array.isArray(payload.when) || !payload.when.every(p => {
    const match = p.kind === 'not' ? p.of : p;
    return match?.kind === 'target_hp_fraction_below' && match.value === 1;
  }))) return false;
  switch (payload.kind) {
    case 'damage':
      return dice.test(payload.dice) && (!payload.scaling ||
        (['character_level','spell_slot_above'].includes(payload.scaling.per) && /^\d+d\d+$/.test(payload.scaling.dice)));
    case 'condition': return payload.op === 'apply';
    case 'grant_effect': return typeof payload.value === 'string';
    case 'modifier': case 'movement': case 'narrative': return true;
    default: return false;
  }
}

export function spellChecks(engine, entity, action, resources, index) {
  const {mechanics:m, targeting} = action;
  if (entity.is_narrative || action.kind !== 'spell' || m.activation?.mode !== 'active' || m.spell_variant_ids?.length
      || m.effects?.length !== 1 || !targeting || !Array.isArray(m.activation.cost)
      || m.activation.cost.some(c => !['action','bonus_action','spell_slot'].includes(c.resource)
        || (c.amount ?? 1) !== 1)) return [];
  const [effect] = m.effects;
  const summon = m.primitive?.type === 'owned_summon' && m.primitive.duration === 'concentration';
  if (!summon && (!targeting.maxTargets || !targeting.allowedRelations.some(r => r === 'enemy' || r === 'ally'))) return [];
  const parts = [effect.on_hit, effect.on_crit, effect.on_fail, effect.on_success, effect.result].flatMap(a => a ?? []);
  if (!parts.every(supported) || (!summon && !parts.some(p =>
    ['damage','condition','modifier','grant_effect'].includes(p.kind)))) return [];
  let cases;
  if (effect.resolution === 'save' && effect.who === 'target' && String(effect.dc).replaceAll(' ', '') === '8+prof+spellcasting') {
    cases = [[1,'Провал спасброска'], [20,'Успех спасброска']];
  } else if (effect.resolution === 'attack_roll' && effect.ability === 'spellcasting' && effect.vs === 'ac') {
    cases = [[10,'Попадание'], [20,'Критическое попадание']];
  } else if (effect.resolution === 'auto' && (summon ||
      (effect.who !== 'self' && targeting.additionalTargetSlotsPerSpellSlotAboveBase))) {
    cases = [[1, summon ? 'Призыв' : 'Эффекты на всех выбранных целях']];
  } else return [];

  const results = [];
  function check(name, run) {
    try {
      const value = run();
      results.push({name, status:'passed'});
      return value;
    } catch {
      // Engine errors and assertion diffs can contain catalog data. Surface the
      // failed scenario without serializing the exception into public reports.
      results.push({name, status:'failed'});
    }
  }
  const casts = entity.level > 0 && entity.level < 9 ? [entity.level, entity.level + 1] : [entity.level];
  const tiers = entity.level === 0 && (targeting.targetSlotsByCharacterLevel ||
    parts.some(p => p.scaling?.per === 'character_level')) ? levels : [5];
  for (const level of tiers) for (const castLevel of casts) for (const [face, label] of cases) {
    const wounds = parts.some(p => p.when?.length) && face !== 20 ? [false, true] : [false];
    for (const wounded of wounds) {
      const context = {engine, entity, index, action, resources, effect, level, castLevel, face, wounded, summon};
      const suffix = (castLevel ? ' · ячейка ' + castLevel : ' · уровень ' + level)
        + (wounded ? ' · раненая цель' : '');
      const result = check(label + suffix, () => {
        const run = resolve(context);
        verifyOutcome(run, context);
        return run;
      });
      if (result && (entity.concentration || summon) && face === cases[0][0]) {
        check((summon ? 'Снятие призыва при смене концентрации' : 'Смена концентрации и снятие эффектов') + suffix,
          () => checkConcentration(result, context));
      }
    }
  }
  return results;
}
