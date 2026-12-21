/** REST-клиент онлайн-боёв + аутентифицированный SSE поверх fetch streaming. */
import { API_BASE_URL, ApiRequestError, apiClient } from '../api/client';
import { newRequestId, safeRequestId } from '../api/requestId';
import { readPersistedAuthToken, signalUnauthorized } from '../api/authSession';
import type { PatchCharacterRuntimeRequest } from '../character/api';
import type { ForgeCharacter } from '../character/types';
import type { Encounter, EncounterState, Combatant, EncounterEvent, BattleLogEntry, EncounterRelation } from './encounterTypes';

export interface ApplyOp {
  command_id?: string;
  interaction?: {
    kind: 'offer';
    offer: {
      source: string;
      target: string;
      expected_runtime_revision: number;
      action_id: string;
      spell_option_id?: string;
      relation: EncounterRelation;
      choices?: Record<string, string[]>;
    };
  } | { kind: 'accept' | 'cancel' | 'decline'; id: string };
  sheet?: {
    character_id: string;
    patch: Omit<PatchCharacterRuntimeRequest, 'current_hp' | 'active_effects'> & { expected_runtime_revision: number };
  };
  revoke_user_id?: string;
  assign_creature?: { actor_id: string; controller_user_id: string | null };
  decision?: {
    actor_id: string;
    field: 'pendingSaves' | 'pendingAttacks';
    pending_id: string;
    costs?: Record<string, { before: number; after: number }>;
    previous_ledger?: unknown;
    ledger?: unknown;
  };
  patches?: { actor_id: string; set?: Record<string, unknown> }[];
  add?: Combatant[];
  remove?: string[];
  round?: number;
  active_index?: number;
  events?: unknown[];
  /** Структурированный журнал: строки боя + адресные записи в журналы персонажей. */
  log?: BattleLogEntry[];
}

export interface EncounterApplyResult {
  seq: number;
  character?: ForgeCharacter;
  committed_seq?: number;
  replayed?: boolean;
  state: EncounterState;
}

// Only the server populates these combatants from locked character sheets.
// Keep this out of the stream's ApplyOp so no optimistic reducer can mistake
// a pair of identities for a complete character.
export interface PartyEnrollment {
  command_id: string;
  add: Required<Pick<Combatant, 'actorId' | 'characterId'>>[];
  log: BattleLogEntry[];
}

/** Bound command writer supplied by useEncounterStream. expectedSeq must be
 * the version of the state snapshot from which the caller built the command. */
export type EncounterApply = (op: ApplyOp, expectedSeq: number) => Promise<EncounterApplyResult>;

export class EncounterStreamError extends ApiRequestError {
  constructor(message: string, status?: number, requestId?: string) {
    super(message, status, undefined, undefined, requestId);
    this.name = 'EncounterStreamError';
  }
}

export interface EncounterStreamOptions {
  signal: AbortSignal;
  onOpen?: () => void;
  onEvent: (event: EncounterEvent) => void;
}

export interface EncounterInvite {
  token: string;
  expires_at: string;
}

export function isEncounterCreationId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(value);
}

export function encounterInviteUrl(encounterId: string, token: string, origin = globalThis.location?.origin ?? ''): string {
  const base = origin.replace(/\/$/, '');
  return `${base}/encounter/${encodeURIComponent(encounterId)}#invite=${encodeURIComponent(token)}`;
}

export function encounterInviteTokenFromHash(hash = globalThis.location?.hash ?? ''): string | null {
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const token = params.get('invite')?.trim() ?? '';
  return token || null;
}

/**
 * Parses only complete SSE frames and returns the unfinished suffix. Exported
 * to keep chunk-boundary/replay behaviour under deterministic unit tests.
 */
export function parseEncounterSSEFrames(input: string): { events: EncounterEvent[]; remainder: string } {
  const events: EncounterEvent[] = [];
  const separator = /\r?\n\r?\n/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = separator.exec(input)) !== null) {
    const frame = input.slice(cursor, match.index);
    cursor = separator.lastIndex;
    const data: string[] = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line === 'data') data.push('');
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (!data.length) continue; // comment/keepalive frame
    try {
      const event = JSON.parse(data.join('\n')) as EncounterEvent;
      if (typeof event.seq === 'number') events.push(event);
    } catch {
      // One malformed server frame must not corrupt the next complete frame.
    }
  }
  return { events, remainder: input.slice(cursor) };
}

async function streamEncounter(id: string, since: number, options: EncounterStreamOptions): Promise<void> {
  const token = readPersistedAuthToken();
  if (!token) {
    signalUnauthorized();
    throw new EncounterStreamError('Требуется авторизация для подключения к бою', 401);
  }

  const clientId = newRequestId();
  const response = await fetch(
    `${API_BASE_URL}/api/encounters/${encodeURIComponent(id)}/stream?since=${Math.max(0, Math.trunc(since))}`,
    {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        'X-Request-ID': clientId,
        Authorization: `Bearer ${token}`,
      },
      cache: 'no-store',
      signal: options.signal,
    },
  ).catch((reason: unknown) => {
    if (options.signal.aborted) throw reason;
    throw new EncounterStreamError('Не удалось подключиться к потоку боя', undefined, clientId);
  });
  if (response.status === 401) signalUnauthorized();
  const requestId = safeRequestId(response.headers.get('x-request-id')) ?? clientId;
  if (!response.ok) {
    throw new EncounterStreamError(
      response.status === 403 ? 'Нет доступа к этому бою'
        : response.status === 404 ? 'Бой удалён или не найден'
        : response.status === 401 ? 'Требуется авторизация для подключения к бою'
        : 'Не удалось подключиться к потоку боя',
      response.status,
      requestId,
    );
  }
  if (!response.body || !(response.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')) {
    throw new EncounterStreamError('Сервер не открыл поток событий боя', response.status, requestId);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    options.onOpen?.();
    let streamDone = false;
    while (!streamDone) {
      const next = await reader.read();
      streamDone = next.done;
      if (streamDone) break;
      const value = next.value;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 1_000_000) {
        throw new EncounterStreamError('Поток боя превысил допустимый размер кадра', response.status, requestId);
      }
      const parsed = parseEncounterSSEFrames(buffer);
      buffer = parsed.remainder;
      for (const event of parsed.events) options.onEvent(event);
    }
    buffer += decoder.decode();
    const parsed = parseEncounterSSEFrames(buffer);
    for (const event of parsed.events) options.onEvent(event);
  } catch (reason) {
    // A replay from the last contiguous sequence replaces this subscription.
    // Releasing the reader alone would leave the old HTTP stream open.
    await reader.cancel().catch(() => undefined);
    throw reason;
  } finally {
    reader.releaseLock();
  }
}

export const encountersApi = {
  async list(): Promise<Encounter[]> {
    const r = await apiClient.get<{ encounters: Encounter[] }>('/api/encounters');
    return r.data.encounters ?? [];
  },
  async create(name: string, creationId?: string): Promise<Encounter> {
    if (creationId !== undefined && !isEncounterCreationId(creationId)) throw new RangeError('Некорректный номер создания боя');
    // Older servers ignore unknown fields. Never replay a keyed request on the legacy route.
    const r = creationId
      ? await apiClient.post<Encounter>('/api/encounters/create', { name, creation_id: creationId })
      : await apiClient.post<Encounter>('/api/encounters', { name });
    if (!r.data?.id || typeof r.data.id !== 'string') throw new Error('Создание боя не подтверждено');
    return r.data;
  },
  async get(id: string): Promise<Encounter> {
    const r = await apiClient.get<Encounter>(`/api/encounters/${id}`);
    return r.data;
  },
  /** Owner-only teardown; the server atomically clears CharacterV3 links. */
  async delete(id: string): Promise<void> {
    await apiClient.delete(`/api/encounters/${id}`);
  },
  /** Последние события боя (общий журнал) для бэкскролла на доске — хронологический порядок. */
  async getEvents(id: string, limit = 100): Promise<EncounterEvent[]> {
    const r = await apiClient.get<{ events: { seq: number; payload?: EncounterEvent }[] }>(`/api/encounters/${id}/events?limit=${limit}`);
    // Сервер отдаёт EncounterEvent-строки {seq, payload}; разворачиваем payload в плоское событие.
    return (r.data.events ?? []).map((e) => ({ ...(e.payload ?? {}), seq: e.seq } as EncounterEvent));
  },
  async issueInvite(id: string): Promise<EncounterInvite> {
    const r = await apiClient.post<EncounterInvite>(`/api/encounters/${id}/invite`, {});
    return r.data;
  },
  async join(id: string, inviteToken?: string): Promise<Encounter> {
    const r = await apiClient.post<Encounter>(`/api/encounters/${id}/join`, inviteToken ? { invite_token: inviteToken } : {});
    return r.data;
  },
  /** Применить операцию — сервер бампит seq, персистит и рассылает подписчикам. */
  async apply(id: string, expectedSeq: number, op: ApplyOp | PartyEnrollment): Promise<EncounterApplyResult> {
    if (!Number.isSafeInteger(expectedSeq) || expectedSeq < 0) {
      throw new RangeError('expectedSeq must be a non-negative safe integer');
    }
    const keyed = op.command_id !== undefined || Boolean(('decision' in op && op.decision) || ('sheet' in op && op.sheet)
      || ('interaction' in op && op.interaction)
      || ('revoke_user_id' in op && op.revoke_user_id) || ('assign_creature' in op && op.assign_creature));
    if (keyed && !isEncounterCreationId(op.command_id)) throw new RangeError('Отсутствует номер команды боя');
    const r = await apiClient.post<EncounterApplyResult>(`/api/encounters/${id}/${keyed ? 'commands' : 'apply'}`, {
      ...op,
      expected_seq: expectedSeq,
    });
    if (keyed && (r.data?.committed_seq !== expectedSeq + 1 || !Number.isSafeInteger(r.data.seq)
      || r.data.seq < r.data.committed_seq || !Array.isArray(r.data.state?.combatants))) {
      throw new ApiRequestError('Результат команды боя не подтверждён');
    }
    return r.data;
  },
  /** Один authenticated SSE-сеанс; reconnect с актуальным since делает hook. */
  stream(id: string, since: number, options: EncounterStreamOptions): Promise<void> {
    return streamEncounter(id, since, options);
  },
};
