// @vitest-environment jsdom
import {act, StrictMode} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ApiRequestError} from '../api/client';
import type {RoguelikeRun} from '../roguelike/api';
import type {SoloCombatState} from '../solo-combat/types';
import {useCombatCommandDispatch} from './useCombatCommandDispatch';

const api = vi.hoisted(() => ({command: vi.fn(), get: vi.fn()}));
vi.mock('../roguelike/api', () => ({roguelikeApi: api}));
(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}
function run(revision = 7) {
  return {id: 'owned-run', phase: 'combat', revision, character_id: 'fighter', character: {id: 'fighter'},
    combat_state: {world: {id: 'fight', revision}, rng: {seed: 'saved-seed', counter: revision}}} as unknown as RoguelikeRun;
}

describe('combat command lifecycle', () => {
  let root: Root, container: HTMLDivElement;
  let dispatch: ReturnType<typeof useCombatCommandDispatch>;
  let sessionKey: string;
  const runRef: {current: RoguelikeRun | null} = {current: null};
  const presentationBlockedRef = {current: false};
  const applyLocal = vi.fn(), setBusy = vi.fn(), setError = vi.fn();
  const applyLaboratory = vi.fn();
  const onAccepted = vi.fn((accepted: RoguelikeRun) => { runRef.current = accepted; });
  const local = vi.fn(() => { throw new Error('Trusted commands must not execute locally'); });
  const intent = {type: 'end_turn', actorId: 'fighter'} as const;
  function Harness() {
    dispatch = useCombatCommandDispatch({sessionKey, runRef, presentationBlockedRef, applyLocal, applyLaboratory, onAccepted, setBusy, setError});
    return null;
  }
  const render = () => act(async () => root.render(<StrictMode><Harness/></StrictMode>));
  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionKey = 'fighter:owned-run'; runRef.current = run(); presentationBlockedRef.current = false;
    container = document.createElement('div'); document.body.append(container); root = createRoot(container);
    await render();
  });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

  it('keeps test-scene objects and dice out of a trusted command, including while feedback is playing', async () => {
    const action = {type:'action' as const, actorId:'fighter', actionId:'spark', targetIds:['target']};
    const command = {intent:action, scenarioObjects:[]};
    presentationBlockedRef.current = true;
    await act(async () => dispatch(action, local, command));
    expect(api.command).not.toHaveBeenCalled();
    presentationBlockedRef.current = false;
    api.command.mockResolvedValueOnce(run(8));
    await act(async () => dispatch(action, local, command));
    expect(api.command).toHaveBeenCalledExactlyOnceWith('owned-run',7,'combat_intent',{intent:action});
    expect(applyLaboratory).not.toHaveBeenCalled();
    runRef.current = null;
    sessionKey = 'lab';
    await render();
    await act(async () => dispatch(action, local, command));
    expect(applyLaboratory).toHaveBeenCalledExactlyOnceWith(command);
    expect(local).not.toHaveBeenCalled();
    expect(api.command).toHaveBeenCalledTimes(1);
  });

  it('serializes the explicit upgrade with gameplay and discards responses after changing sessions', async () => {
    const pending = deferred<RoguelikeRun>(); api.command.mockReturnValueOnce(pending.promise);
    let completion: Promise<void>;
    await act(async () => { completion = dispatch.upgrade(); dispatch(intent, local); });
    expect(api.command).toHaveBeenCalledTimes(1);
    expect(api.command.mock.calls[0].slice(0,4)).toEqual(['owned-run',7,'upgrade_combat_rules',{}]);
    sessionKey = 'other:other-run'; const other = {...run(2),id:'other-run'}; runRef.current = other;
    await render();
    await act(async () => { pending.resolve(run(8)); await completion; });
    expect(onAccepted).not.toHaveBeenCalled(); expect(runRef.current).toBe(other);
    expect(setBusy.mock.calls).toEqual([[true]]);
  });

  it('reconciles a lost response before unlocking and uses the confirmed revision on the next click', async () => {
    const command = deferred<RoguelikeRun>(), reconciliation = deferred<RoguelikeRun>();
    api.command.mockReturnValueOnce(command.promise); api.get.mockReturnValueOnce(reconciliation.promise);
    await act(async () => { dispatch(intent, local); dispatch(intent, local); });
    await render();
    await act(async () => dispatch(intent, local));
    expect(api.command).toHaveBeenCalledTimes(1);
    expect(api.command).toHaveBeenLastCalledWith('owned-run', 7, 'combat_intent', {intent});
    await act(async () => command.reject(new Error('Ответ потерян')));
    expect(api.get).toHaveBeenCalledExactlyOnceWith('owned-run');
    await render();
    await act(async () => dispatch(intent, local));
    expect(api.command).toHaveBeenCalledTimes(1);
    expect(setBusy.mock.calls).toEqual([[true]]);
    expect(onAccepted).not.toHaveBeenCalled();

    const committed = run(8), serialized = JSON.stringify(committed);
    await act(async () => reconciliation.resolve(committed));
    expect(onAccepted).toHaveBeenCalledExactlyOnceWith(committed);
    expect(runRef.current).toBe(committed);
    expect(JSON.stringify(committed)).toBe(serialized);
    expect(setBusy.mock.calls).toEqual([[true], [false]]);
    expect(setError).toHaveBeenLastCalledWith(expect.stringContaining('Состояние боя обновлено'));
    expect(local).not.toHaveBeenCalled();
    expect(applyLocal).not.toHaveBeenCalled();

    const next = run(9); api.command.mockResolvedValueOnce(next);
    await act(async () => dispatch(intent, local));
    expect(api.command).toHaveBeenLastCalledWith('owned-run', 8, 'combat_intent', {intent});
    expect(onAccepted).toHaveBeenLastCalledWith(next);
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it.each(['unavailable', 'incomplete', 'older', 'wrong-run', 'ended', 'next-fight'] as const)('blocks writes until a manual GET succeeds when reconciliation is %s', async failure => {
    const confirmed = runRef.current;
    api.command.mockRejectedValueOnce(new ApiRequestError('Устарело', 409, 'run_revision_conflict', undefined, 'revision-11'));
    if (failure === 'unavailable') api.get.mockRejectedValueOnce(new Error('Offline'));
    else if (failure === 'older') api.get.mockResolvedValueOnce(run(6));
    else if (failure === 'wrong-run') api.get.mockResolvedValueOnce({...run(8), id: 'other'});
    else if (failure === 'ended') api.get.mockResolvedValueOnce({...run(8), phase: 'ended'});
    else if (failure === 'next-fight') api.get.mockResolvedValueOnce({...run(8), combat_state: {world: {id: 'different'}}});
    else api.get.mockResolvedValueOnce({...run(8), character: null});
    await act(async () => dispatch(intent, local));
    expect(runRef.current).toBe(confirmed);
    expect(onAccepted).not.toHaveBeenCalled();
    expect(setBusy.mock.calls).toEqual([[true], [false]]);
    expect(setError).toHaveBeenLastCalledWith(expect.stringContaining('Номер запроса: revision-11'), 'refresh');
    await render();
    await act(async () => {dispatch(intent, local); await dispatch.upgrade();});
    expect(api.command).toHaveBeenCalledTimes(1);
    const refreshed = run(8);
    api.get.mockResolvedValueOnce(refreshed);
    await act(async () => {await Promise.all([dispatch.refresh(), dispatch.refresh()]);});
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(onAccepted).toHaveBeenCalledExactlyOnceWith(refreshed);
    expect(api.command).toHaveBeenCalledTimes(1);
    api.command.mockResolvedValueOnce(run(9));
    await act(async () => dispatch(intent, local));
    expect(api.command).toHaveBeenCalledTimes(2);
    expect(api.command).toHaveBeenLastCalledWith('owned-run', 8, 'combat_intent', {intent});
  });

  it.each(['stale-command', 'wrong-world', 'old-upgrade'] as const)('reconciles an invalid success receipt (%s) before continuing', async failure => {
    api.command.mockResolvedValueOnce(failure === 'wrong-world'
      ? {...run(8), combat_state: {world: {id: 'different'}}}
      : run(failure === 'old-upgrade' ? 5 : 7));
    const refreshed = run(9);
    api.get.mockResolvedValueOnce(refreshed);
    await act(async () => {
      if (failure === 'old-upgrade') await dispatch.upgrade();
      else dispatch(intent, local);
    });
    expect(api.command).toHaveBeenCalledOnce();
    expect(api.get).toHaveBeenCalledExactlyOnceWith('owned-run');
    expect(onAccepted).toHaveBeenCalledExactlyOnceWith(refreshed);
  });

  it.each([[409, 'combat_decision_stale'], [409, 'combat_revision_stale'], [409, 'party_revision_conflict'],
    [undefined, undefined], [408, undefined], [502, undefined]] as const)('only reads after %s (%s)', async (status, code) => {
    api.command.mockRejectedValueOnce(new ApiRequestError('Ошибка', status, code, undefined, 'request-1'));
    api.get.mockResolvedValueOnce(run(8));
    await act(async () => dispatch(intent, local));
    expect(api.command).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledExactlyOnceWith('owned-run');
    expect(runRef.current?.revision).toBe(8);
    expect(setError).toHaveBeenLastCalledWith(expect.stringContaining('Номер запроса: request-1'));
  });

  it('only reads to recover from an unconfirmed upgrade, retaining its receipt until explicitly requested again', async () => {
    api.command.mockRejectedValueOnce(new ApiRequestError('Ошибка', 503, undefined, undefined, 'request-12'));
    api.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(run(8));
    await act(async () => dispatch.upgrade());
    expect(setError).toHaveBeenLastCalledWith(expect.stringContaining('request-12'), 'refresh');
    await act(async () => {await dispatch.upgrade(); await dispatch.refresh();});
    expect(api.command).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(runRef.current?.revision).toBe(8);
    expect(localStorage.getItem('boh:combat-rules-upgrade:v1:owned-run')).toContain(api.command.mock.calls[0][4]);
  });

  it('allows held-roll continuations through the presentation gate without sending a regular command', async () => {
    presentationBlockedRef.current = true;
    await act(async () => dispatch(intent, local));
    expect(api.command).not.toHaveBeenCalled();
    const continuations = [{type: 'd20_interrupt', actorId: 'fighter'},
      {type: 'death_save', actorId: 'fighter', phase: 'resolved'}] as const;
    for (const continuation of continuations) {
      api.command.mockResolvedValueOnce(run(runRef.current!.revision + 1));
      await act(async () => dispatch(continuation, local));
      expect(api.command).toHaveBeenLastCalledWith('owned-run', runRef.current!.revision - 1,
        'combat_intent', {intent: continuation});
    }
    expect(api.command).toHaveBeenCalledTimes(2);
    expect(api.get).not.toHaveBeenCalled();
    expect(local).not.toHaveBeenCalled();
  });

  it.each(['accepted', 'lost-response'] as const)('does not publish a late %s from the previous route or unlock the next run', async outcome => {
    const previous = deferred<RoguelikeRun>(), current = deferred<RoguelikeRun>();
    api.command.mockReturnValueOnce(previous.promise).mockReturnValueOnce(current.promise);
    await act(async () => dispatch(intent, local));
    sessionKey = 'other:other-run';
    const nextRun = {...run(2), id: 'other-run'};
    runRef.current = nextRun;
    await render();
    await act(async () => dispatch(intent, local));
    expect(api.command).toHaveBeenCalledTimes(2);
    await act(async () => outcome === 'accepted' ? previous.resolve(run(8)) : previous.reject(new Error('Old response lost')));
    expect(onAccepted).not.toHaveBeenCalled();
    expect(api.get).not.toHaveBeenCalled();
    expect(runRef.current).toBe(nextRun);
    expect(setBusy.mock.calls).toEqual([[true], [true]]);
    expect(setError.mock.calls).toEqual([[null], [null]]);
    await act(async () => dispatch(intent, local));
    expect(api.command).toHaveBeenCalledTimes(2);
    const accepted = {...nextRun, revision: 3};
    await act(async () => current.resolve(accepted));
    expect(onAccepted).toHaveBeenCalledExactlyOnceWith(accepted);
    expect(setBusy.mock.calls).toEqual([[true], [true], [false]]);
  });

  it('discards a reconciliation that finishes after the route changes', async () => {
    const reconciliation = deferred<RoguelikeRun>();
    api.command.mockRejectedValueOnce(new Error('Response lost'));
    api.get.mockReturnValueOnce(reconciliation.promise);
    await act(async () => dispatch(intent, local));
    expect(api.get).toHaveBeenCalledExactlyOnceWith('owned-run');
    sessionKey = 'other:other-run'; runRef.current = {...run(2), id: 'other-run'};
    await render();
    await act(async () => reconciliation.resolve(run(8)));
    expect(onAccepted).not.toHaveBeenCalled();
    expect(setError.mock.calls).toEqual([[null]]);
    expect(setBusy.mock.calls).toEqual([[true]]);
    expect(runRef.current.id).toBe('other-run');
  });

  it('does not publish or reconcile after the owning page unmounts', async () => {
    const command = deferred<RoguelikeRun>(); api.command.mockReturnValueOnce(command.promise);
    await act(async () => dispatch(intent, local));
    await act(async () => root.render(null));
    await act(async () => command.reject(new Error('Response lost')));
    expect(api.get).not.toHaveBeenCalled();
    expect(onAccepted).not.toHaveBeenCalled();
    expect(setError.mock.calls).toEqual([[null]]);
    expect(setBusy.mock.calls).toEqual([[true]]);
  });

  it('keeps errors from local preview execution local and does not create a server command', async () => {
    runRef.current = null;
    const failLocal = () => { throw new Error('OutOfRange: target is outside 30 ft range'); };
    await act(async () => dispatch(intent, failLocal as () => SoloCombatState));
    expect(api.command).not.toHaveBeenCalled();
    expect(api.get).not.toHaveBeenCalled();
    expect(applyLocal).not.toHaveBeenCalled();
    expect(setBusy).not.toHaveBeenCalled();
    expect(setError).toHaveBeenLastCalledWith('Цель вне дистанции действия (30 фт.).');
  });
});
