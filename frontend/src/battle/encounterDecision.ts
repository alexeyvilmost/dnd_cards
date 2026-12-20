import { newRequestId } from '../api/requestId';
import { RULES_ENGINE_RUNTIME_TURN_STATE_KEY } from '../character/runtime';
import type { EngineEvent, RuntimeState } from '../mvp/contracts';
import { canonicalStringify, sha256String } from '../rules-core/determinism';
import type { Combatant, PendingAttack, PendingSave } from './encounterTypes';
import { isEncounterCreationId, type ApplyOp } from './encountersApi';
import { restoreNegatedPendingAttack } from './pendingAttack';

type Decision = NonNullable<ApplyOp['decision']>;
type Command = Pick<ApplyOp, 'patches' | 'log'> & { command_id: string; decision: Decision };

export interface EncounterDecisionDraft {
  seq: number;
  op: Command;
  pendingHash: string;
  effectsHash: string;
  savePassed?: boolean;
  negated?: boolean;
}

interface DecisionInput {
  own: Combatant;
  seq: number;
  message?: string;
  events?: EngineEvent[];
}

type Resolution = DecisionInput & (
  | { field: 'pendingSaves'; pending: PendingSave; savePassed: boolean }
  | { field: 'pendingAttacks'; pending: PendingAttack; reaction?: {
    before: RuntimeState;
    after: RuntimeState;
    negated: boolean;
    previousTurn: Record<string, unknown> | null | undefined;
    nextTurn: Record<string, unknown>;
  } }
);

function stamp(value: unknown): string {
  return sha256String(canonicalStringify(value));
}

export function decisionStorageKey(userId: string, roomId: string, characterId: string): string {
  return 'encounter:decision:v1:' + stamp([userId, roomId, characterId]);
}

// Keep only the unconfirmed command in this tab, never auth credentials, the
// full character or the room. Losing a response must not roll a second time.
export function cacheDecision(key: string, draft: EncounterDecisionDraft | null): boolean {
  try {
    if (draft) sessionStorage.setItem(key, JSON.stringify(draft));
    else sessionStorage.removeItem(key);
    return true;
  } catch { return false; }
}

export function matchingPrompt(draft: EncounterDecisionDraft, own: Combatant) {
  const { field, actor_id, pending_id } = draft.op.decision;
  if (actor_id !== own.actorId || (field !== 'pendingSaves' && field !== 'pendingAttacks')) return;
  return own[field]?.find((pending) => pending.id === pending_id && stamp(pending) === draft.pendingHash);
}

export function readDecision(key: string, own: Combatant): EncounterDecisionDraft | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const draft: EncounterDecisionDraft = JSON.parse(raw);
    if (Number.isSafeInteger(draft.seq) && draft.seq >= 0 && isEncounterCreationId(draft.op?.command_id)
      && matchingPrompt(draft, own)) return draft;
  } catch { /* Corrupt or unavailable tab storage cannot authorize a command. */ }
  cacheDecision(key, null);
  return null;
}

function savePatch(own: Combatant, pending: PendingSave, saved: boolean) {
  const out = saved ? pending.onSuccess : pending.onFail;
  return {
    hp: Math.max(0, own.hp + out.hpDelta),
    temp: Math.max(0, (own.temp ?? 0) + out.tempDelta),
    activeEffects: [...(own.activeEffects ?? []), ...(out.addEffects ?? [])],
  };
}

export function prepareEncounterDecision(input: Resolution): EncounterDecisionDraft {
  const { own, seq, pending } = input;
  if (!own.characterId) throw new Error('В бою нет персонажа для этого решения.');
  const decision: Decision = { actor_id: own.actorId, field: input.field, pending_id: pending.id };
  const op: Command = { command_id: newRequestId(), decision };
  const draft: EncounterDecisionDraft = {
    op, seq, pendingHash: stamp(pending), effectsHash: stamp(own.activeEffects ?? []),
  };
  if (!matchingPrompt(draft, own)) throw new Error('Состав ожидающих решений изменился.');
  const log = (input.events ?? []).map(payload => ({
    message: '', targetCharacterId: own.characterId, type: payload.type, payload,
  }));
  if (log.length || input.message) op.log = [...(input.message ? [{ message: input.message }] : []), ...log];
  if (input.field === 'pendingSaves') {
    draft.savePassed = input.savePassed;
    op.patches = [{ actor_id: own.actorId, set: savePatch(own, input.pending, input.savePassed) }];
  } else if (input.reaction) {
    const { before, after, negated, previousTurn, nextTurn } = input.reaction;
    if (stamp(before.inventory) !== stamp(after.inventory) || stamp(before.equipment) !== stamp(after.equipment)) {
      throw new Error('Реакция меняет снаряжение. Согласуйте её с мастером.');
    }
    const costs: NonNullable<Decision['costs']> = {};
    for (const [resource, value] of Object.entries(after.resources)) {
      const current = before.resources[resource] ?? 0;
      if (value > current) throw new Error('Восстановление ресурсов этой реакцией требует участия мастера.');
      if (value < current) costs[resource] = { before: current, after: value };
    }
    decision.costs = costs;
    decision.previous_ledger = previousTurn?.[RULES_ENGINE_RUNTIME_TURN_STATE_KEY];
    decision.ledger = nextTurn[RULES_ENGINE_RUNTIME_TURN_STATE_KEY];
    draft.negated = negated;
    op.patches = [{ actor_id: own.actorId, set: {
      hp: after.hp.current, temp: after.hp.temp, activeEffects: after.activeEffects,
    } }];
  }
  return draft;
}

/** Rebuild only after a definite version rejection and an explicit click.
 * The dice and the chosen reaction stay fixed. Never replay a stale HP value
 * or replace effects that were added while the player was deciding. */
export function rebaseDecision(draft: EncounterDecisionDraft, own: Combatant, seq: number): EncounterDecisionDraft | null {
  const pending = matchingPrompt(draft, own);
  if (!pending) return null;
  const op = { ...draft.op, command_id: newRequestId() };
  if ('onFail' in pending && draft.savePassed !== undefined) {
    op.patches = [{ actor_id: own.actorId, set: savePatch(own, pending, draft.savePassed) }];
  } else if ('attackTotal' in pending && draft.negated !== undefined) {
    if (stamp(own.activeEffects ?? []) !== draft.effectsHash) return null;
    const pools = { hp: own.hp, maxHp: own.maxHp, temp: own.temp ?? 0 };
    const { hp, temp } = draft.negated ? restoreNegatedPendingAttack(pools, pending) : pools;
    op.patches = [{ actor_id: own.actorId, set: { ...op.patches?.[0].set, hp, temp } }];
  }
  return { ...draft, seq, op };
}
