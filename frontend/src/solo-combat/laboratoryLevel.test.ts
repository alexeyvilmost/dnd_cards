// @vitest-environment jsdom
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {actionsApi, classesApi, racesApi, spellsApi, variablesApi} from '../api/client';
import {loadSheetCombatParticipant} from '../character/sheetCombatTargetRuntime';
import type {ForgeCharacter} from '../character/types';
import {executeAction} from '../engine/execute';
import {hitDiceResourceKey} from '../engine/resources';
import type {Monster} from '../monsters/types';
import type {Action, CharacterClass, Race, Spell} from '../types';
import {createSoloCombatState} from './engine';
import {changeLaboratoryLevel, prepareLaboratoryCharacter} from './laboratoryLevel';
import {changeLaboratoryScene, laboratoryCharacter, laboratoryHistory, readLaboratorySession, saveLaboratoryAction, saveLaboratorySession} from './laboratorySession';
import {laboratoryRandom, performLaboratoryAction} from './laboratoryAction';
import {laboratorySnapshots} from './laboratorySnapshots';

const spell = {
  id:'aa000000-0000-4000-8000-000000000001', name:'Искра', card_number:'SPELL-LAB-TEST', level:0,
  mechanics:{
    spell_class_list_ids:['CLASS-wizard'],
    activation:{mode:'active',cast_time:{unit:'action',amount:1},cost:[{resource:'action',amount:1}]},
    targeting:{target:'single',range_ft:60},
    effects:[{resolution:'attack_roll',ability:'spellcasting',attack_kind:'spell_ranged',vs:'ac',
      on_hit:[{kind:'damage',dice:'1d6',type:'fire',scaling:{per:'character_level',dice:'1d6'}}]}],
  },
} as unknown as Spell;
const action = {
  id:'aa000000-0000-4000-8000-000000000002', card_number:'ACTION-LAB-TEST', name:'Дар', type:'class_feature',
  mechanics:{activation:{mode:'active',cost:[{resource:'action',amount:1}]},
    targeting:{target:'self',range:{distance:0,unit:'ft'}},
    effects:[{resolution:'auto',result:[{kind:'healing',amount:1}]}]},
} as unknown as Action;
const wizard = {id:'wizard',card_number:'CLASS-wizard',name:'Волшебник',hit_die:'d6',
  level_progression:{5:{actions:[action.id]}}} as unknown as CharacterClass;
const fighter = {id:'fighter',card_number:'CLASS-fighter',name:'Воин',hit_die:'d10'} as CharacterClass;
const subclass = {id:'aa000000-0000-4000-8000-000000000003',card_number:'CLASS-sub',name:'Школа',parent_class_id:wizard.id} as CharacterClass;
const character = {
  id:'hero', name:'Учёный', user_id:'owner', access_mode:'owner', character_type:'free',
  system_id:'dnd5e-2024', ruleset_version:'2024', runtime_revision:4, level:2,
  class_id:'wizard', race_id:'human', class_levels:{wizard:2}, abilities:{str:10,dex:12,con:10,int:16,wis:12,cha:10},
  current_hp:5, max_hp:10, resources:{action:1,bonus_action:0,reaction:1,spell_slot_1:1},
  max_resources:{action:1,bonus_action:1,reaction:1,spell_slot_1:3},
  spell_ids:[spell.id],resolved_choices:{'builder:manual_spells':[spell.id]}, turn_state:{temp_hp:2},
} as unknown as ForgeCharacter;
const enemy: Monster = {
  id:'aa000000-0000-4000-8000-000000000004', slug:'training', name:'Мишень', size:'medium', creature_type:'construct',
  armor_class:10, max_hp:10, speed:30, initiative_bonus:0, proficiency_bonus:2, challenge_rating:'1',
  abilities:{str:10,dex:10,con:10,int:10,wis:10,cha:10}, action_ids:[], effect_ids:[], ai:{strategy:'melee_chase'},
  description:'', alignment:'', token_url:'', source:'', created_at:'', updated_at:'',
};

async function openScene() {
  const participant = await loadSheetCombatParticipant({character,cards:new Map()});
  const state = await createSoloCombatState({character,participant,selected:[{monster:enemy,quantity:1}],
    actions:[],effects:[],rng:()=>0.5});
  saveLaboratorySession(character.id,state,{hero:character},true);
  return state;
}

describe('laboratory level projection', () => {
  beforeEach(() => {
    vi.spyOn(classesApi,'getClass').mockImplementation(async id => [wizard,fighter,subclass].find(c=>c.id===id)!);
    vi.spyOn(racesApi,'getRace').mockResolvedValue({id:'human',name:'Человек',speed:30} as Race);
    vi.spyOn(spellsApi,'getSpell').mockResolvedValue(spell);
    vi.spyOn(actionsApi,'getAction').mockResolvedValue(action);
    vi.spyOn(actionsApi,'getActions').mockResolvedValue({actions:[],total:0,page:1,limit:100});
    vi.spyOn(variablesApi,'getVariables').mockResolvedValue({variables:[],total:0,page:1,limit:100});
  });
  afterEach(() => {vi.restoreAllMocks();localStorage.clear();});

  it.each([[1,1,2], [4,1,2], [5,2,3], [10,2,4], [11,3,4], [16,3,5], [17,4,6], [20,4,6]])(
    'compiles level %i with %i cantrip dice and +%i proficiency', async (level,dice,bonus) => {
      const source = structuredClone(character);
      const row = await prepareLaboratoryCharacter(source,level);
      const participant = await loadSheetCombatParticipant({character:row,cards:new Map()});
      const actor = participant.canonical.world.actors.hero;
      expect(actor.character).toMatchObject({level,profBonus:bonus,classLevels:{wizard:level}});
      expect(actor.runtime.hp).toEqual({max:level*4+2,current:level*2+1,temp:2});
      expect(actor.runtime.resources.bonus_action).toBe(0);
      expect(actor.runtime.maxResources[hitDiceResourceKey('d6')!]).toBe(level);
      expect(actor.runtime.maxResources.spell_slot_3).toBe(level<5?undefined:level===5?2:3);
      expect(participant.canonical.actions.some(a=>a.sourceEntityIds.includes(action.id))).toBe(level>=5);
      const cantrip = participant.canonical.actions.find(a=>a.sourceEntityIds.includes(spell.id))!;
      const result = executeAction(actor.runtime,cantrip.mechanics,{character:{...actor.character,spellcastingMod:3},
        target:{ac:1},rng:()=>0.5});
      const damage = result.events.find(event=>event.type==='damage');
      expect(damage?.type==='damage' && damage.roll?.dice.length).toBe(dice);
      expect(source).toEqual(character);
    });

  it('removes unavailable tiers, then restores subclass and secondary levels from the original build',async()=>{
    const high = {...character,level:8,class_levels:{wizard:5,fighter:3},subclass_ids:{wizard:subclass.id},
      max_resources:{...character.max_resources,spell_slot_3:2},resources:{...character.resources,spell_slot_3:1}};
    const low = await prepareLaboratoryCharacter(high,1);
    expect(low.class_levels).toEqual({wizard:1});
    expect(low.subclass_ids).toEqual({});
    expect(low.max_resources).not.toHaveProperty('spell_slot_3');
    const restored = await prepareLaboratoryCharacter(low,8);
    expect(restored.class_levels).toEqual(high.class_levels);
    expect(restored.subclass_ids).toEqual(high.subclass_ids);
    expect(restored.max_resources).toMatchObject({spell_slot_3:2,[hitDiceResourceKey('d10')!]:3});
    expect((await prepareLaboratoryCharacter(low,11)).class_levels).toEqual({wizard:8,fighter:3});
  });

  it.each([0,2.1,21,NaN])('rejects invalid level %s before loading any catalog entries',async level=>{
    await expect(prepareLaboratoryCharacter(character,level)).rejects.toThrow('от 1 до 20');
    expect(classesApi.getClass).not.toHaveBeenCalled();
  });

  it('persists level and grants across reload and permits returning to a saved attempt at another level',async()=>{
    const snapshots = new Map<string,string>();
    vi.spyOn(laboratorySnapshots,'add').mockImplementation(async raw=>{
      const key = String(snapshots.size); snapshots.set(key,raw); return key;
    });
    vi.spyOn(laboratorySnapshots,'get').mockImplementation(async key=>snapshots.get(key));
    const start = await openScene();
    const history = await changeLaboratoryScene('hero','remember');
    await changeLaboratoryLevel(start,11);
    const session = readLaboratorySession('hero')!;
    expect(session.state.world.actors.hero.character.level).toBe(11);
    expect(session.state.tokens).toEqual(start.tokens);
    expect(session.state.initiative).toEqual(start.initiative);
    expect(session.state.log).toEqual(start.log);
    expect(laboratoryCharacter(character,'hero').level).toBe(11);
    const restored = await changeLaboratoryScene('hero','start',history);
    expect(laboratoryCharacter(character,'hero').level).toBe(2);
    await changeLaboratoryScene('hero','previous',restored);
    expect(laboratoryCharacter(character,'hero').level).toBe(11);
    expect(character.level).toBe(2);
  });

  it('replays a miss as a critical hit from the same unspent state and can recover the miss',async()=>{
    const snapshots = new Map<string,string>();
    vi.spyOn(laboratorySnapshots,'add').mockImplementation(async raw=>{
      const key = String(snapshots.size); snapshots.set(key,raw); return key;
    });
    vi.spyOn(laboratorySnapshots,'get').mockImplementation(async key=>snapshots.get(key));
    vi.spyOn(laboratorySnapshots,'remove').mockImplementation(async key=>{snapshots.delete(key);});
    const before = await openScene();
    const enemyId = Object.keys(before.tokens).find(k=>k!=='hero')!;
    before.world.actors[enemyId].runtime.hp = {current:40, max:40, temp:0};
    before.tokens[enemyId].position = {...before.tokens.hero.position, x:before.tokens.hero.position.x + 3};
    before.battleMap = undefined;
    saveLaboratorySession('hero',before,{hero:character});
    const actionId = before.catalogActions.find(a=>a.sourceEntityIds.includes(spell.id))!.id;
    const command = {intent:{type:'action' as const, actorId:'hero', actionId, targetIds:[enemyId]}};
    const miss = performLaboratoryAction(before, command, {d20:1});
    expect(miss.world.actors[enemyId].runtime.hp.current).toBe(40);
    expect(miss.world.actors.hero.runtime.resources.action).toBe(0);
    expect(before.world.actors.hero.runtime.resources.action).toBe(1);
    await saveLaboratoryAction('hero',miss,{hero:character},{before,command},()=>true,vi.fn());
    const saved = laboratoryHistory('hero');
    expect(saved.action?.name).toContain('Искра');
    const updated = await changeLaboratoryScene('hero','action',saved,()=>true,{d20:20,other:'max'});
    const critical = readLaboratorySession('hero')!;
    expect(critical.state.world.actors[enemyId].runtime.hp.current).toBe(28);
    expect(critical.characters.hero.resources?.action).toBe(0);
    const retry = await changeLaboratoryScene('hero','action',updated,()=>true,{d20:20,other:'min'});
    expect(readLaboratorySession('hero')!.state.world.actors[enemyId].runtime.hp.current).toBe(38);
    await changeLaboratoryScene('hero','previous',retry);
    expect(readLaboratorySession('hero')!.state.world.actors[enemyId].runtime.hp.current).toBe(28);
    expect(laboratoryHistory('hero').action).toBeUndefined();
  });

  it('does not replace the ordinary random source or accidentally force d20 on other dice',()=>{
    expect(laboratoryRandom({d20:1},()=>0.5).rollDie!(6)).toBe(4);
    expect(laboratoryRandom({other:'max'},()=>0.5).rollDie!(20)).toBe(11);
    expect(()=>laboratoryRandom({d20:21})).toThrow('от 1 до 20');
  });

  it('forces the target save and damage dice through the normal automatic decision',async()=>{
    vi.mocked(spellsApi.getSpell).mockResolvedValue({...spell, name:'Разряд',
      mechanics:{...spell.mechanics,effects:[{resolution:'save',who:'target',ability:'dex',dc:'8 + prof + spellcasting',
        on_fail:[{kind:'damage',dice:'1d8',type:'lightning'}],on_success:[]}]},
    });
    const before = await openScene();
    const target = Object.keys(before.tokens).find(k=>k!=='hero')!;
    before.battleMap = undefined;
    before.tokens[target].position = {...before.tokens.hero.position, x:before.tokens.hero.position.x + 3};
    const actionId = before.catalogActions.find(a=>a.sourceEntityIds.includes(spell.id))!.id;
    const command = {intent:{type:'action' as const, actorId:'hero', actionId, targetIds:[target]}};
    const hp = (d20:number) => performLaboratoryAction(before,command,{d20,other:'max'}).world.actors[target].runtime.hp.current;
    expect(hp(1)).toBe(2);
    expect(hp(20)).toBe(10);
  });

  it('keeps the previous scene on cancellation or when another tab saves during projection',async()=>{
    const state = await openScene();
    const original = readLaboratorySession('hero');
    await expect(changeLaboratoryLevel(state,5,()=>false)).rejects.toThrow('Сцена изменилась');
    expect(readLaboratorySession('hero')).toEqual(original);
    const change = changeLaboratoryLevel(state,11);
    saveLaboratorySession('hero',{...state,boardRevision:state.boardRevision+1},{hero:character});
    await expect(change).rejects.toThrow('Сцена изменилась');
    expect(readLaboratorySession('hero')?.state.boardRevision).toBe(state.boardRevision+1);
  });
});
