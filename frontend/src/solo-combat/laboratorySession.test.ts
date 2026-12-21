// @vitest-environment jsdom
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {ForgeCharacter} from '../character/types';
import fixture from '../pages/rulesLabFixture.generated.json';
import {createWorld, type ActorState, type RulesetReference} from '../rules-core/domain';
import {changeLaboratoryScene, clearLaboratorySession, laboratoryCharacter, laboratoryHistory,readLaboratoryCopy,restoreLaboratoryCopy,
  readLaboratorySession, saveLaboratoryAction, saveLaboratorySession} from './laboratorySession';
import {laboratorySnapshots} from './laboratorySnapshots';
import type {SoloCombatState} from './types';

const storage = new Map<string, string>();
let sequence = 0;
const id = 'hero';
const key = 'bagofholding:combat-lab:hero';
function scene(ids = [id, 'ally', 'enemy']): SoloCombatState {
  const actors = ids.map(actorId => {
    const actor = structuredClone(fixture.roots.magicInitiateFighter.actor) as unknown as ActorState;
    actor.id = actorId;
    actor.runtime.hp.current = 12;
    actor.runtime.resources.action = 1;
    return actor;
  });
  const world = createWorld({id: 'lab', ruleset: fixture.source.ruleset as RulesetReference, actors});
  world.scene = {mode:'encounter', initiative:ids, activeIndex:0, round:1, turnStarted:true};
  return {
    schemaVersion:1, characterId:id, controlledCharacterIds:ids.filter(actorId => actorId !== 'enemy'),
    runtimeRevision:3, world, catalogActions:[], actionPresentation:{}, actorPresentation:{}, playerActionIds:[],
    certifiedPlayerActionIds:[], resourceBindings:{}, tokens:Object.fromEntries(ids.map((actorId,x) =>
      [actorId,{actorId,position:{x,y:1},color:'#fff'}])),
    initiative:ids.map((actorId,index) => ({actorId,die:15-index,bonus:0,total:15-index})),
    log:[], outcome:'active', battleMap:{id:'woods',name:'Лес',features:[]},
  } as unknown as SoloCombatState;
}
const rows = Object.fromEntries([id, 'ally'].map(actorId => [actorId, {
  id:actorId, current_hp:20, user_id:'owner', runtime_revision:3, turn_state:{untouched:true},
} as unknown as ForgeCharacter]));

describe('laboratory replay snapshots', () => {
  beforeEach(() => {
    localStorage.clear(); storage.clear(); sequence = 0;
    vi.spyOn(laboratorySnapshots, 'add').mockImplementation(async raw => { storage.set(String(++sequence),raw); return String(sequence); });
    vi.spyOn(laboratorySnapshots, 'get').mockImplementation(async snapshot => storage.get(snapshot));
    vi.spyOn(laboratorySnapshots, 'remove').mockImplementation(async snapshot => { storage.delete(snapshot); });
  });
  afterEach(() => {vi.restoreAllMocks(); localStorage.clear();});

  const owned=async()=>new Set(['hero','ally']);
  async function prepareAccountCopy(){
    const characters=structuredClone(rows);
    for (const row of Object.values(characters)) {
      row.access_mode='owner';
      row.notes='private notes';
      row.turn_state={...row.turn_state,access_token:'private credential'};
    }
    const before=scene(),next=scene();
    before.catalogActions=[{id:'spark',name:'Искра'} as SoloCombatState['catalogActions'][number]];
    saveLaboratorySession(id,before,characters,true);
    const start=await changeLaboratoryScene(id,'remember');
    await changeLaboratoryScene(id,'start',start);
    next.world.actors.ally.runtime.hp.current=6;
    await saveLaboratoryAction(id,next,characters,{before,command:{intent:{type:'action',actorId:id,actionId:'spark',targetIds:['enemy']}}},()=>true,vi.fn());
    return readLaboratoryCopy(id,'owner');
  }
  it('moves a scene, both replay points and an action without transferring private fields or local keys',async()=>{
    const document=await prepareAccountCopy();
    const serialized=JSON.stringify(document);
    expect(serialized).not.toMatch(/private notes|private credential|history|"key"/);
    expect(document.snapshots.action?.command.intent).toMatchObject({actionId:'spark'});
    const previous=laboratoryHistory(id);
    clearLaboratorySession(id);
    await restoreLaboratoryCopy(id,'owner',JSON.parse(serialized),owned);
    expect(readLaboratorySession(id)?.characters.ally.current_hp).toBe(6);
    const restored=laboratoryHistory(id);
    expect(storage.size).toBe(3);
    expect(restored.action?.name).toBe('Искра');
    for(const slot of ['start','previous','action'] as const){
      expect(restored[slot]?.key).toBeTruthy();
      expect(restored[slot]?.key).not.toBe(previous[slot]?.key);
    }
    expect(await readLaboratoryCopy(id,'owner')).toEqual(document);
    const restarted=await changeLaboratoryScene(id,'start',restored);
    expect(readLaboratorySession(id)?.characters.ally.current_hp).toBe(12);
    await changeLaboratoryScene(id,'previous',restarted);
    expect(readLaboratorySession(id)?.characters.ally.current_hp).toBe(6);
  });
  it.each(['owner','removed','wrongId','forgedKey','command','position','schema','actor'] as const)('rejects a foreign or malformed %s before staging any snapshots',async reason=>{
    const document=await prepareAccountCopy();
    const seen=localStorage.getItem(key);
    const writes=vi.mocked(laboratorySnapshots.add).mock.calls.length;
    if(reason==='owner')document.snapshots.previous!.characters.ally.user_id='other';
    if(reason==='wrongId')document.scene.characters.hero.id='someone';
    if(reason==='forgedKey')Object.assign(document.scene,{history:{start:{key:'forged'}}});
    if(reason==='command')document.snapshots.action!.command.intent.actorId='enemy';
    const state=document.snapshots.start!.turnState.solo_combat_v1 as SoloCombatState;
    if(reason==='position')state.tokens.enemy.position.x=0.1;
    if(reason==='schema')Object.assign(state,{schemaVersion:777});
    if(reason==='actor')delete state.world.actors.ally;
    await expect(restoreLaboratoryCopy(id,'owner',document,reason==='removed'?async()=>new Set([id]):owned)).rejects.toThrow();
    expect(localStorage.getItem(key)).toBe(seen);
    expect(laboratorySnapshots.add).toHaveBeenCalledTimes(writes);
  });
  it.each(['quota','localStorage','changed','unmounted'] as const)('rolls back only newly staged account snapshots on %s',async reason=>{
    const document=await prepareAccountCopy();
    const saved=Array.from(storage.entries());
    let seen=localStorage.getItem(key);
    const add=vi.mocked(laboratorySnapshots.add);
    const writer=add.getMockImplementation()!;
    let active=true;
    add.mockImplementationOnce(async raw=>{
      if(reason==='changed') {
        seen=JSON.stringify({...JSON.parse(seen!),extra:true});
        localStorage.setItem(key,seen);
      }
      if(reason==='unmounted')active=false;
      return writer(raw);
    });
    if(reason==='quota')add.mockRejectedValueOnce(Error('quota'));
    if(reason==='localStorage')vi.spyOn(Storage.prototype,'setItem').mockImplementationOnce(()=>{throw Error('quota');});
    await expect(restoreLaboratoryCopy(id,'owner',document,owned,()=>active)).rejects.toThrow(/изменилась|свободное место/);
    expect(localStorage.getItem(key)).toBe(seen);
    expect(Array.from(storage.entries())).toEqual(saved);
  });

  it('restores a full scene, then swaps attempts including initiative, resources, pending decisions and logs', async () => {
    const before = structuredClone(rows);
    const state = scene();
    saveLaboratorySession(id, state, rows, true);
    const start = await changeLaboratoryScene(id, 'remember');
    expect(start.start).toMatchObject({map:'Лес',participants:3,round:1});
    const opening = readLaboratorySession(id);
    state.tokens.enemy.position.x = 9;
    state.world.actors.ally.runtime.hp.current = 2;
    state.world.actors.hero.runtime.resources.action = 0;
    state.initiative[0].total = 4;
    state.pendingAlertSwapActorIds = ['ally'];
    state.log.push({id:'record',text:'Проверка'} as SoloCombatState['log'][number]);
    saveLaboratorySession(id, state, rows);
    const attempt = readLaboratorySession(id);
    expect(attempt?.characters.ally.current_hp).toBe(2);
    expect(laboratoryHistory(id)).toEqual(start);
    const replay = await changeLaboratoryScene(id, 'start', start);
    expect(readLaboratorySession(id)).toEqual(opening);
    const returned = await changeLaboratoryScene(id, 'previous', replay);
    expect(readLaboratorySession(id)).toEqual(attempt);
    expect(returned.start).toEqual(start.start);
    expect(storage.size).toBe(2);
    expect(rows).toEqual(before);
    expect(laboratoryCharacter(rows.hero, id, true).current_hp).toBe(20);
    clearLaboratorySession(id);
    expect(storage.size).toBe(0);
    expect(readLaboratorySession(id)).toBeNull();
  });

  it('commits only a durable action pointer, including after a cancelled or failed replacement', async () => {
    const before = scene(), next = scene();
    const warn = vi.fn();
    const command = {intent:{type:'action' as const, actorId:id, actionId:'spark', targetIds:['enemy']}};
    saveLaboratorySession(id, before, rows);
    await saveLaboratoryAction(id, next, rows, {before,command}, ()=>true, warn);
    const original = laboratoryHistory(id);
    expect(original.action).toBeDefined();
    await expect(saveLaboratoryAction(id, next, rows, {before,command}, ()=>false, warn)).rejects.toThrow('изменилась');
    expect(storage.size).toBe(1);
    expect(laboratoryHistory(id)).toEqual(original);
    storage.set(original.action!.key, '{}');
    await expect(changeLaboratoryScene(id,'action',original)).rejects.toThrow('повреждена');
    expect(laboratoryHistory(id)).toEqual(original);
    vi.mocked(laboratorySnapshots.add).mockRejectedValueOnce(Error('quota'));
    next.world.actors.hero.runtime.hp.current = 7;
    await saveLaboratoryAction(id, next, rows, {before,command}, ()=>true, warn);
    expect(warn).toHaveBeenCalledOnce();
    expect(storage.size).toBe(0);
    expect(laboratoryHistory(id).action).toBeUndefined();
    expect(readLaboratorySession(id)?.characters.hero.current_hp).toBe(7);
  });

  it('keeps an existing version 1 scene unchanged until the first explicit checkpoint', async () => {
    saveLaboratorySession(id, scene(), rows);
    const legacy = JSON.parse(localStorage.getItem(key)!);
    delete legacy.history;
    localStorage.setItem(key, JSON.stringify(legacy));
    expect(readLaboratorySession(id)?.characters.hero.current_hp).toBe(12);
    expect(laboratoryHistory(id)).toEqual({});
    await expect(changeLaboratoryScene(id, 'start')).rejects.toThrow('Сначала сохраните');
    expect(localStorage.getItem(key)).toBe(JSON.stringify(legacy));
    const first = await changeLaboratoryScene(id, 'remember');
    saveLaboratorySession(id, scene([id,'enemy']), {hero:rows.hero});
    const updated = await changeLaboratoryScene(id, 'remember', first);
    expect(updated.start?.participants).toBe(2);
    expect(storage.size).toBe(1);
    await expect(changeLaboratoryScene(id, 'start', first)).rejects.toThrow('другой вкладке');
  });

  it('only drops the old scene and copies once a confirmed new one fits', async () => {
    saveLaboratorySession(id, scene(), rows);
    const history = await changeLaboratoryScene(id, 'remember');
    const replacement = scene([id,'enemy']);
    vi.spyOn(Storage.prototype,'setItem').mockImplementationOnce(() => { throw Error('quota'); });
    expect(() => saveLaboratorySession(id,replacement,{hero:rows.hero},true)).toThrow('свободное место');
    expect(laboratoryHistory(id)).toEqual(history);
    expect(storage.has(history.start!.key)).toBe(true);
    saveLaboratorySession(id,replacement,{hero:rows.hero},true);
    expect(laboratoryHistory(id)).toEqual({});
    expect(storage.size).toBe(0);
    expect(readLaboratorySession(id)?.state.initiative).toHaveLength(2);
  });

  it.each(['indexedDB', 'localStorage', 'missing', 'changed'] as const)('leaves the live scene intact on %s failure', async failure => {
    saveLaboratorySession(id, scene(), rows);
    const history = await changeLaboratoryScene(id, 'remember');
    let before = localStorage.getItem(key);
    if (failure === 'indexedDB') vi.mocked(laboratorySnapshots.add).mockRejectedValueOnce(new Error('quota'));
    if (failure === 'localStorage') vi.spyOn(Storage.prototype,'setItem').mockImplementationOnce(() => {throw Error('quota');});
    if (failure === 'missing') vi.mocked(laboratorySnapshots.get).mockResolvedValueOnce(undefined);
    if (failure === 'changed') vi.mocked(laboratorySnapshots.add).mockImplementationOnce(async raw => {
      storage.set(String(++sequence),raw);
      saveLaboratorySession(id, scene([id,'enemy']), {hero:rows.hero});
      before = localStorage.getItem(key);
      return String(sequence);
    });
    await expect(changeLaboratoryScene(id, 'start', history)).rejects.toThrow(/свободное место|не найдена|другой вкладке/);
    expect(localStorage.getItem(key)).toBe(before);
    expect(storage.size).toBe(1);
    expect(storage.has(history.start!.key)).toBe(true);
  });
});
