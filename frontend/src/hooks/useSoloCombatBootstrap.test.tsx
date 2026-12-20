// @vitest-environment jsdom
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {ForgeCharacter} from '../character/types';
import type {RoguelikeRun} from '../roguelike/api';
import type {SoloCombatState} from '../solo-combat/types';
import type {Action} from '../types';
import {useSoloCombatBootstrap} from './useSoloCombatBootstrap';
import {ApiRequestError} from '../api/client';

const mocks=vi.hoisted(()=>({character:vi.fn(),run:vi.fn(),command:vi.fn(),initiative:vi.fn(),participant:vi.fn(),refresh:vi.fn(),create:vi.fn(),prepare:vi.fn()}));
vi.mock('../solo-combat/laboratoryLevel',()=>({prepareLaboratoryCharacter:mocks.prepare}));
vi.mock('../character/api',()=>({charactersV3Api:{get:mocks.character}}));
vi.mock('../roguelike/api',()=>({roguelikeApi:{get:mocks.run,command:mocks.command,initiativeOptions:mocks.initiative}}));
vi.mock('../api/client',async original=>({...await original<typeof import('../api/client')>(),actionsApi:{getActions:async()=>({actions:[]})}}));
vi.mock('../utils/cardsIndex',()=>({getCardsIndex:async()=>new Map()}));
vi.mock('../character/sheetCombatTargetRuntime',()=>({loadSheetCombatParticipant:mocks.participant}));
vi.mock('../solo-combat/persistence',()=>({
  readSoloCombatState:(turn:ForgeCharacter['turn_state'])=>turn?.solo_combat_v1,
  writeSoloCombatState:(_:unknown,scene:SoloCombatState|null)=>({solo_combat_v1:scene}),
}));
vi.mock('../solo-combat/engine',async original=>({...await original<typeof import('../solo-combat/engine')>(),refreshSoloCombatParticipants:mocks.refresh,createSoloCombatState:mocks.create}));
vi.mock('../monsters/api',()=>({monstersApi:{get:async(id:string)=>({id,action_ids:[],effect_ids:[]})}}));
(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;

function deferred<T>() {let resolve!:(value:T)=>void;const promise=new Promise<T>(yes=>{resolve=yes;});return {promise,resolve};}
const character=(id:string)=>({id,user_id:'owner',runtime_revision:3,turn_state:{}} as ForgeCharacter);
const state=(id:string)=>({characterId:id,controlledCharacterIds:[id],world:{id:`world-${id}`}} as SoloCombatState);
const run=(id:string)=>({id:`run-${id}`,character_id:id,revision:5,phase:'combat',character:character(id),combat_state:state(id)} as RoguelikeRun);

describe('combat route bootstrap ownership',()=>{
  let root:Root,container:HTMLDivElement;
  let options:Omit<Parameters<typeof useSoloCombatBootstrap>[0],'id'|'roguelikeRunId'>;
  const setState=vi.fn(),setBusy=vi.fn(),setError=vi.fn(),navigate=vi.fn(),persist=vi.fn(),requestChoice=vi.fn();
  function Harness({id,roguelikeRunId}:{id:string;roguelikeRunId:string|null}){useSoloCombatBootstrap({...options,id,roguelikeRunId});return null;}
  const render=(id:string,roguelikeRunId:string|null=`run-${id}`)=>act(async()=>root.render(<Harness id={id} roguelikeRunId={roguelikeRunId}/>));
  beforeEach(()=>{
    vi.clearAllMocks();mocks.character.mockImplementation(async(id:string)=>character(id));mocks.run.mockImplementation(async(id:string)=>run(id.slice(4)));
    mocks.participant.mockResolvedValue({});mocks.refresh.mockImplementation(async({state:current})=>current);
    options={navigate,persist,requestChoice,initialRequestedRef:{current:[]},initialAlliesRef:{current:[]},
      characterRef:{current:null},trustedRunRef:{current:null},participantCharactersRef:{current:{}},
      setCharacter:vi.fn(),setParticipantCharacters:vi.fn(),setOpeningState:vi.fn(),setState,setBusy,setStaleRulesSnapshot:vi.fn(),setError};
    container=document.createElement('div');document.body.append(container);root=createRoot(container);
  });
  afterEach(async()=>{await act(async()=>root.unmount());container.remove();localStorage.clear();});

  it.each([false,true])('reopens a laboratory setup URL without replacing a saved attempt unless confirmed (%s)',async replace=>{
    const saved={...state('a'),runtimeRevision:3};
    localStorage.setItem('bagofholding:combat-lab:a',JSON.stringify({version:1,characters:{a:character('a')},turnState:{solo_combat_v1:saved}}));
    options.laboratory=true;options.replaceLaboratory=replace;options.laboratoryLevel=11;
    mocks.prepare.mockImplementation(async (row,level)=>({...row,level}));
    options.initialRequestedRef.current=[{id:'monster',quantity:1}];
    mocks.create.mockResolvedValue(state('a'));
    await render('a',null);
    if(replace) {
      expect(mocks.prepare).toHaveBeenCalledOnce();
      expect(options.characterRef.current?.level).toBe(11);
      expect(persist).toHaveBeenCalledExactlyOnceWith(state('a'),true);
      expect(navigate).toHaveBeenCalledExactlyOnceWith('/combat-lab/a',{replace:true});
    } else {
      expect(mocks.prepare).not.toHaveBeenCalled();
      expect(persist).not.toHaveBeenCalled();
      expect(mocks.create).not.toHaveBeenCalled();
      expect(setState).toHaveBeenLastCalledWith(saved);
    }
    expect(mocks.command).not.toHaveBeenCalled();
  });

  it.each([true,false])('projects only the main character on fresh laboratory routes (%s)',async laboratory=>{
    const hero={...character('a'),level:2};
    const ally={...character('ally'),level:3};
    mocks.character.mockImplementation(async id=>id==='a'?hero:ally);
    mocks.prepare.mockImplementation(async (row,level)=>({...row,level}));
    mocks.create.mockResolvedValueOnce(state('a'));
    options.laboratory=laboratory;options.laboratoryLevel=17;
    options.initialRequestedRef.current=[{id:'monster',quantity:1}];
    options.initialAlliesRef.current=['ally'];
    await render('a',null);
    expect(mocks.prepare).toHaveBeenCalledTimes(laboratory?1:0);
    expect(options.participantCharactersRef.current.a.level).toBe(laboratory?17:2);
    expect(options.participantCharactersRef.current.ally.level).toBe(3);
    expect(hero.level).toBe(2);
    expect(mocks.command).not.toHaveBeenCalled();
  });

  it('does not let a late previous character response replace the current owned battle',async()=>{
    const first=deferred<ForgeCharacter>();mocks.character.mockImplementation((id:string)=>id==='a'?first.promise:Promise.resolve(character(id)));
    await render('a');await render('b');const accepted=options.trustedRunRef.current;
    await act(async()=>first.resolve(character('a')));
    expect(options.trustedRunRef.current).toBe(accepted);expect(accepted?.id).toBe('run-b');
    expect(setState).toHaveBeenLastCalledWith(state('b'));expect(mocks.command).not.toHaveBeenCalled();expect(persist).not.toHaveBeenCalled();
  });

  it.each(['new route','unmount'] as const)('discards restored participant preparation after %s',async mode=>{
    const refreshed=deferred<SoloCombatState>();mocks.refresh.mockReturnValueOnce(refreshed.promise);
    mocks.character.mockImplementation(async(id:string)=>id==='a'?{...character(id),turn_state:{solo_combat_v1:state(id)}}:character(id));
    await render('a',null);expect(mocks.refresh).toHaveBeenCalledOnce();
    if(mode==='new route')await render('b');else await act(async()=>root.render(null));
    const calls=setState.mock.calls.length,rows=options.participantCharactersRef.current;
    await act(async()=>refreshed.resolve(state('a')));
    expect(setState.mock.calls).toHaveLength(calls);expect(options.participantCharactersRef.current).toBe(rows);
    expect(persist).not.toHaveBeenCalled();
  });

  it('reconciles accepted initialization after a lost reply without initializing again',async()=>{
    const admitted={...run('a'),combat_state:undefined,trusted_combat_available:true};
    mocks.run.mockResolvedValueOnce(admitted).mockResolvedValueOnce(run('a'));
    mocks.initiative.mockResolvedValueOnce({enabled:true,run_revision:5,character_id:'a',runtime_revision:3,options:[]});
    mocks.command.mockRejectedValueOnce(new Error('lost reply'));
    await render('a');
    expect(mocks.command).toHaveBeenCalledExactlyOnceWith('run-a',5,'initialize_combat',{});
    expect(mocks.run).toHaveBeenCalledTimes(2);expect(options.trustedRunRef.current?.combat_state).toEqual(state('a'));
    expect(setState).toHaveBeenLastCalledWith(state('a'));expect(setError).toHaveBeenLastCalledWith(null);
    expect(persist).not.toHaveBeenCalled();
  });

  it('does not make the opening playable before the first local save is confirmed', async () => {
    options.initialRequestedRef.current = [{id:'monster',quantity:1}];
    mocks.create.mockResolvedValueOnce(state('a'));
    persist.mockRejectedValueOnce(new ApiRequestError('gateway', 502, undefined, undefined, 'new-01'));
    await render('a',null);
    expect(persist).toHaveBeenCalledExactlyOnceWith(state('a'));
    expect(setState.mock.calls).toEqual([[null]]);
    expect(setError).toHaveBeenLastCalledWith(expect.stringContaining('new-01'), 'reload');
    expect(setBusy).toHaveBeenLastCalledWith(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('retains the original command reference on a failed reconciliation without suggesting a reset', async () => {
    mocks.run.mockResolvedValueOnce({...run('a'),combat_state:undefined,trusted_combat_available:true})
      .mockRejectedValueOnce(new ApiRequestError('gateway', 502, undefined, undefined, 'read-01'));
    mocks.initiative.mockResolvedValueOnce({enabled:true,run_revision:5,character_id:'a',runtime_revision:3,options:[]});
    mocks.command.mockRejectedValueOnce(new ApiRequestError('World state error', 500, 'run_state_error', undefined, 'start-01'));
    await render('a');
    expect(mocks.command).toHaveBeenCalledOnce();
    expect(setError).toHaveBeenLastCalledWith('Не удалось получить состояние боя. Обновите страницу. Номер запроса: start-01');
    expect(options.setStaleRulesSnapshot).toHaveBeenLastCalledWith(false);
    expect(options.trustedRunRef.current).toBeNull();
  });

  it.each([{revision:4}, {id:'run-b'}, {character:character('b')}])('ignores a mismatched recovery snapshot %o', async patch => {
    mocks.run.mockResolvedValueOnce({...run('a'),combat_state:undefined,trusted_combat_available:true})
      .mockResolvedValueOnce({...run('a'),...patch});
    mocks.initiative.mockResolvedValueOnce({enabled:true,run_revision:5,character_id:'a',runtime_revision:3,options:[]});
    mocks.command.mockRejectedValueOnce(new Error('lost reply'));
    await render('a');
    expect(mocks.command).toHaveBeenCalledOnce();
    expect(options.trustedRunRef.current).toBeNull();
    expect(setState.mock.calls).toEqual([[null]]);
    expect(setError).toHaveBeenLastCalledWith(expect.stringContaining('состояние участника'));
  });

  it('refuses mismatched run membership before any initialization or local persistence',async()=>{
    mocks.run.mockResolvedValueOnce(run('foreign'));
    await render('a');
    expect(options.trustedRunRef.current).toBeNull();expect(setState.mock.calls).toEqual([[null]]);
    expect(setError).toHaveBeenLastCalledWith('Этот лист не участвует в активной встрече забега');
    expect(mocks.command).not.toHaveBeenCalled();expect(mocks.participant).not.toHaveBeenCalled();expect(persist).not.toHaveBeenCalled();
  });

  it.each([{id:'alpha',resource:'initiative_alpha',faces:4},{id:'beta',resource:'initiative_beta',faces:6}])(
    'retains the offered $resource action for canonical preview and submits only its ID',async({id,resource,faces})=>{
      const action:Action={id,name:`Offered ${id}`,description:`Offer snapshot ${id}`,card_number:`offered-${id}`,
        rarity:'common',resource:'free_action',action_type:'item_property',created_at:'2026-10-07',updated_at:'2026-10-07',mechanics:{
        activation:{mode:'triggered',cost:[{resource}],trigger:{events:['initiative_roll']}},
        effects:[{resolution:'auto',result:[{kind:'modifier',op:'bonus_die',faces,sign:1}]}],
      }};
      mocks.run.mockResolvedValueOnce({...run('a'),combat_state:undefined,trusted_combat_available:true});
      mocks.initiative.mockResolvedValueOnce({enabled:true,run_revision:5,character_id:'a',runtime_revision:3,options:[action]});
      requestChoice.mockResolvedValueOnce({check_maneuver:[id]});mocks.command.mockResolvedValueOnce(run('a'));
      await render('a');
      expect(requestChoice).toHaveBeenCalledOnce();
      const choice=requestChoice.mock.calls[0][0][0];
      expect(choice.items.find((item:{id:string})=>item.id===id)?.previewAction).toBe(action);
      expect(choice.items.find((item:{id:string})=>item.id==='none')?.previewAction).toBeUndefined();
      expect(mocks.command).toHaveBeenCalledExactlyOnceWith('run-a',5,'initialize_combat',{initiative_maneuver_action_id:id});
      expect(mocks.participant).not.toHaveBeenCalled();expect(persist).not.toHaveBeenCalled();
      expect(setState).toHaveBeenLastCalledWith(state('a'));
    },
  );
});
