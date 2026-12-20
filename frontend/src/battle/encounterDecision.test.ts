// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../api/client';
import type { RuntimeState } from '../mvp/contracts';
import { cacheDecision, decisionStorageKey, prepareEncounterDecision, readDecision, rebaseDecision } from './encounterDecision';
import type { Combatant, PendingAttack, PendingSave } from './encounterTypes';
import { useEncounterDecisions } from './useEncounterDecisions';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const save: PendingSave = {
  id: 'save', sourceName: 'Кастер', actionName: 'Искра', ability: 'dex', dc: 13,
  onFail: { hpDelta: -4, tempDelta: -1 }, onSuccess: { hpDelta: -1, tempDelta: 0 },
};
const attack: PendingAttack = {
  id: 'hit', sourceName: 'Цель', attackName: 'Удар', attackTotal: 16, damage: 5, hpDamage: 3, tempHpDamage: 2,
};
const own: Combatant = {
  characterId: 'sheet', actorId: 'actor', name: 'Герой', hp: 9, temp: 1, maxHp: 13,
  pendingSaves: [save], pendingAttacks: [attack],
};
const scope = decisionStorageKey('player', 'room', 'sheet');
function prepare() {
  return prepareEncounterDecision({
    own, seq: 4, field: 'pendingSaves', pending: save, savePassed: false, message: 'Спасбросок',
    events: [{ type: 'narrative', text: 'Бросок' }],
  });
}
afterEach(() => { sessionStorage.clear(); vi.restoreAllMocks(); });

describe('одно подтверждение решения на общей доске', () => {
  it('передаёт решение, журнал и новые хиты, сохраняя другую очередь на сервере', () => {
    const draft = prepare();
    expect(draft.op.patches).toEqual([{ actor_id: 'actor', set: { hp: 5, temp: 0, activeEffects: [] } }]);
    expect(draft.op.log?.[1]).toMatchObject({ targetCharacterId: 'sheet', type: 'narrative' });
    expect(draft.op.decision).toEqual({ actor_id: 'actor', field: 'pendingSaves', pending_id: 'save' });
    expect(JSON.stringify(draft)).not.toContain('Кастер');
    expect(cacheDecision(scope, draft)).toBe(true);
    expect(readDecision(scope, own)).toEqual(draft);
    expect(readDecision(decisionStorageKey('other', 'room', 'sheet'), own)).toBeNull();
    expect(readDecision(decisionStorageKey('player', 'elsewhere', 'sheet'), own)).toBeNull();
    expect(readDecision(scope, { ...own, pendingSaves: [{ ...save, dc: 15 }] })).toBeNull();
    expect(sessionStorage.getItem(scope)).toBeNull();
  });

  it('оставляет кубики и применяет прежние дельты к изменённым хитам только после явного повтора', () => {
    const draft = prepare();
    const updated = rebaseDecision(draft, { ...own, hp: 2, temp: 4 }, 6)!;
    expect(updated.seq).toBe(6);
    expect(updated.op.command_id).not.toBe(draft.op.command_id);
    expect(updated.op.log).toEqual(draft.op.log);
    expect(updated.op.patches?.[0].set).toMatchObject({ hp: 0, temp: 3 });
    expect(rebaseDecision(draft, { ...own, pendingSaves: [] }, 7)).toBeNull();
  });

  it('оплачивает только дельты ресурсов реакции и не затирает чужие эффекты при конфликте', () => {
    const before: RuntimeState = { resources: { reaction: 1, spell_slot_1: 2, other: 3 },
      maxResources: {}, hp: { current: 9, max: 13, temp: 1 }, activeEffects: [], inventory: [], equipment: {} };
    const after = { ...before, resources: { ...before.resources, reaction: 0, spell_slot_1: 1 }, hp: { current: 12, max: 13, temp: 3 } };
    const ledger = { schemaVersion: 1, firedThisTurn: ['shield'], firedThisRest: [] };
    const draft = prepareEncounterDecision({ field: 'pendingAttacks', own, pending: attack, seq: 5,
      reaction: { before, after, negated: true, previousTurn: null, nextTurn: { rules_engine_runtime_v1: ledger } } });
    expect(draft.op.decision.costs).toEqual({ reaction: { before: 1, after: 0 }, spell_slot_1: { before: 2, after: 1 } });
    expect(draft.op.decision.ledger).toEqual(ledger);
    expect(rebaseDecision(draft, { ...own, hp: 12, temp: 0 }, 7)?.op.patches?.[0].set).toMatchObject({ hp: 13, temp: 2 });
    expect(rebaseDecision(draft, { ...own, activeEffects: [{ id: 'new', name: 'Новое' }] }, 7)).toBeNull();
    expect(prepareEncounterDecision({ field: 'pendingAttacks', own, pending: attack, seq: 5 }).op.patches).toBeUndefined();
  });

  it('не подтверждает оставшийся открытым диалог после выхода из листа', async () => {
    const node = createRoot(document.createElement('div'));
    let finish!: () => void;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    const resolveSave = vi.fn(async () => { await wait; return prepare(); });
    const apply = vi.fn();
    function Harness() {
      useEncounterDecisions({
        enabled: true, own, seq: 4, scope, apply, refresh: async () => {}, save: resolveSave, attack: vi.fn(),
      });
      return null;
    }
    await act(async () => node.render(createElement(Harness)));
    expect(resolveSave).toHaveBeenCalledTimes(1);
    await act(async () => node.unmount());
    await act(async () => finish());
    expect(apply).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(scope)).toBeNull();
  });

  it('после потери ответа и перезагрузки ждёт подтверждения и повторяет тот же запрос без переброса', async () => {
    let node = createRoot(document.createElement('div'));
    let issue: ReturnType<typeof useEncounterDecisions> = null;
    let actor: Combatant = own;
    const resolveSave = vi.fn(async () => prepare());
    const resolveAttack = vi.fn(async () => prepareEncounterDecision({ field: 'pendingAttacks', own, pending: attack, seq: 5 }));
    const apply = vi.fn().mockRejectedValueOnce(new ApiRequestError('Сеть недоступна'));
    const refresh = vi.fn(async () => {});
    function Harness() {
      issue = useEncounterDecisions({
        enabled: true, own: actor, seq: 4, scope, apply, refresh, save: resolveSave, attack: resolveAttack,
      });
      return null;
    }
    const render = () => node.render(createElement(Harness));
    const retry = () => issue?.retry();
    await act(async () => render());
    expect(refresh).not.toHaveBeenCalled();
    expect(resolveAttack).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledTimes(1);
    await act(async () => node.unmount());
    node = createRoot(document.createElement('div'));
    await act(async () => render());
    expect(apply).toHaveBeenCalledTimes(1);
    expect(resolveSave).toHaveBeenCalledTimes(1);
    apply.mockImplementationOnce(async () => {
      actor = { ...own, pendingSaves: [], pendingAttacks: [] };
      render();
      return { seq: 5, state: { combatants: [actor] } };
    });
    await act(async () => { retry(); retry(); });
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[0]).toEqual(apply.mock.calls[1]);
    expect(sessionStorage.getItem(scope)).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => node.unmount());
  });
});
