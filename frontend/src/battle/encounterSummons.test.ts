import {describe,expect,it} from 'vitest';
import {writeSheetCanonicalWorld} from '../character/sheetCanonicalWorld';
import {familiarWorld} from './encounterSummons.fixture';
import {projectEncounterSummons,reconcileEncounterCompanions} from './encounterSummons';

const params={seed:'familiar-roll',round:2,previous:[],hp:8};
describe('shared board companion projection',()=>{
  it.each([['owl','Сова'],['cat','Кошка']])('imports %s once, keeps rolled initiative and writes zero HP through the core',async(form,name)=>{
    const source=familiarWorld('owner',form);
    const input={...params,character:{id:'owner',turn_state:writeSheetCanonicalWorld({},'owner',source)}};
    const first=await reconcileEncounterCompanions(input as unknown as Parameters<typeof reconcileEncounterCompanions>[0]);
    if(first.status!=='ready')throw Error('Missing familiar projection');
    const row=first.public.companions[0];
    expect(row).toMatchObject({name,kind:'familiar',initiative:expect.any(Number),modifier:expect.any(Number)});
    expect(row.initiative!-row.modifier!).toBeGreaterThanOrEqual(1);
    expect(row.initiative!-row.modifier!).toBeLessThanOrEqual(20);
    const previous={key:row.key,round:2,initiative:row.initiative};
    const world=first.patch.world!;
    const next=projectEncounterSummons(world,'owner',{...params,seed:'another-roll',previous:[previous]},[]);
    expect(next.companions).toEqual(first.public.companions);
    expect(next.updated).toBeUndefined();
    const gone=projectEncounterSummons(world,'owner',{...params,previous:[{...previous,hp:0}]},[]);
    expect(gone.companions).toEqual([]);
    const actor=gone.updated!.actors['owner:familiar'];
    expect(actor.runtime.hp.current).toBe(0);
    expect(actor.familiarState?.presence).toBe('disappeared_zero_hp');
    expect(projectEncounterSummons(gone.updated!,'owner',params,[]).companions).toEqual([]);
    expect(source.actors['owner:familiar'].familiarState?.presence).toBe('present');
  });
  it('rejects mismatched ownership and impossible HP',()=>{
    const world=familiarWorld('owner');
    const row=projectEncounterSummons(world,'owner',params,[]).companions[0];
    expect(()=>projectEncounterSummons(world,'owner',{...params,previous:[{key:row.key,round:2,hp:10000}]},[])).toThrow(/health/);
    world.actors['owner:familiar'].controllerId='other';
    expect(()=>projectEncounterSummons(world,'owner',params,[])).toThrow(/ownership/);
  });
  it('refreshes the familiar reaction on its own turn only and rejects a replaced profile',()=>{
    const imported=projectEncounterSummons(familiarWorld('owner'),'owner',params,[]);
    const actor=imported.updated!.actors['owner:familiar'];
    const row=imported.companions[0];
    actor.familiarState!.reactionAvailable=false;
    actor.runtime.resources.reaction=0;
    const previous={key:row.key,round:2,initiative:row.initiative};
    const project=(firstTurn:boolean)=>projectEncounterSummons(imported.updated!,'owner',{...params,previous:[{...previous,firstTurn,ownerTurn:!firstTurn}]},[]);
    expect(project(false).updated).toBeUndefined();
    const refreshed=project(true).updated!.actors['owner:familiar'];
    expect(refreshed.familiarState?.reactionAvailable).toBe(true);
    expect(refreshed.runtime.resources.reaction).toBe(1);
    const before={...row,ac:99};
    expect(()=>projectEncounterSummons(imported.updated!,'owner',{...params,previous:[{...previous,before}]},[])).toThrow(/delegated/);
    actor.attackProfile!.sourceEntityIds[0]='invented';
    expect(()=>writeSheetCanonicalWorld({},'owner',imported.updated!)).toThrow(/attackProfile/);
  });
});
