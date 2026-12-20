import { ApiRequestError, apiClient, formatRequestError } from '../api/client';
import {playCommittedEvents} from '../audio/commandSounds';
import { cached } from '../api/apiCache';
import { activeRunId, notifyRunUpdated } from '../roguelike/navigation';
import type { EngineEvent } from '../mvp/contracts';
import type { ForgeCharacter, ForgeCharacterPreview, SaveForgeCharacterRequest } from './types';
import type {InventoryLine} from './inventoryBatch';

export const CHARACTER_V3_ACCESS_ERROR_EVENT = 'dnd-cards:character-v3-access-error';

export type CharacterV3Operation =
  | 'list'
  | 'get'
  | 'create'
  | 'update'
  | 'delete'
  | 'read_events'
  | 'write_events'
  | 'runtime'
  | 'runtime_command';

export interface CharacterV3AccessErrorDetail {
  status: 401 | 403;
  operation: CharacterV3Operation;
  message: string;
}

type RoguelikeCharacterIntent = 'combat' | 'level_up' | 'camp' | 'camp_action';

function activeRoguelikeCampContext(): { runId: string; intent: 'camp' } | undefined {
  if (typeof window === 'undefined' || !window.location.pathname.startsWith('/characters-v3/')) return undefined;
  const runId = new URLSearchParams(window.location.search).get('roguelike')?.trim() ?? '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(runId)) return undefined;
  return { runId, intent: 'camp' };
}

export class CharacterV3AccessError extends Error {
  constructor(
    message: string,
    readonly status: 401 | 403,
    readonly operation: CharacterV3Operation,
  ) {
    super(message);
    this.name = 'CharacterV3AccessError';
  }
}

const FORBIDDEN_MESSAGES: Readonly<Record<CharacterV3Operation, string>> = {
  list: 'Нет доступа к списку персонажей.',
  get: 'Нет доступа к этому персонажу.',
  create: 'Нет прав на создание персонажа.',
  update: 'Нет прав на изменение этого персонажа.',
  delete: 'Нет прав на удаление этого персонажа.',
  read_events: 'Нет доступа к журналу этого персонажа.',
  write_events: 'Нет прав на изменение журнала этого персонажа.',
  runtime: 'Нет прав на изменение состояния этого персонажа.',
  runtime_command: 'Нет прав на атомарную команду состояния.',
};

function requestStatus(error: unknown): number | undefined {
  if (error instanceof ApiRequestError) return error.status;
  if (typeof error !== 'object' || error === null) return undefined;
  const candidate = error as { status?: unknown; response?: { status?: unknown } };
  if (typeof candidate.status === 'number') return candidate.status;
  return typeof candidate.response?.status === 'number'
    ? candidate.response.status
    : undefined;
}

function notifyAccessError(error: CharacterV3AccessError): void {
  if (typeof window === 'undefined') return;
  const detail: CharacterV3AccessErrorDetail = {
    status: error.status,
    operation: error.operation,
    message: error.message,
  };
  window.dispatchEvent(new CustomEvent<CharacterV3AccessErrorDetail>(
    CHARACTER_V3_ACCESS_ERROR_EVENT,
    { detail },
  ));
}

async function characterV3Request<T>(
  operation: CharacterV3Operation,
  request: () => Promise<T>,
): Promise<T> {
  try {
    return await request();
  } catch (error) {
    const status = requestStatus(error);
    if (error instanceof ApiRequestError && status === 403 && error.code === 'item_not_available') {
      throw new ApiRequestError('Один из выбранных предметов недоступен этому персонажу. Проверьте снаряжение и выберите доступный предмет.', status, error.code, error.field, error.requestId);
    }
    if (status !== 401 && status !== 403) throw error;
    const accessError = new CharacterV3AccessError(
      formatRequestError(status === 401
        ? 'Сессия истекла. Войдите снова и повторите действие.'
        : FORBIDDEN_MESSAGES[operation], error),
      status,
      operation,
    );
    notifyAccessError(accessError);
    throw accessError;
  }
}

/** Friendly inline text for screens that already own an error region. */
export function characterV3ErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof CharacterV3AccessError) return error.message;
  if (!(error instanceof ApiRequestError)) return fallback;
  if (error.code === 'runtime_revision_conflict') {
    return formatRequestError('Лист уже изменился. Проверьте текущее состояние персонажа.', error);
  }
  // An upstream failure may contain technical details instead of an API message.
  return formatRequestError(error.status && error.status < 500 ? error.message : fallback, error);
}

export interface CharacterEventRow {
  id: string;
  character_id: string;
  client_event_id?: string;
  ts: string;
  type: string;
  payload: EngineEvent;
  created_at?: string;
}

export interface CreateCharacterEventItem {
  client_event_id?: string;
  ts?: string;
  type: string;
  payload: EngineEvent;
}

export function withClientEventIds(events: CreateCharacterEventItem[]): CreateCharacterEventItem[] {
  return events.map((event) => ({
    ...event,
    client_event_id: event.client_event_id ?? createClientEventId(),
  }));
}

function createClientEventId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // UUID v4-compatible fallback for older WebViews. Randomness is sufficient
  // for an idempotency key; the database remains the final uniqueness guard.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const value = Math.floor(Math.random() * 16);
    return (char === 'x' ? value : (value & 0x3) | 0x8).toString(16);
  });
}

// API новой системы персонажей (characters_v3). Весь surface защищён строгой
// JWT-аутентификацией; 403 означает отсутствие ownership/write-доступа.
export const charactersV3Api = {
  equipmentAuthority: (): Promise<{enabled: boolean}> => characterV3Request('runtime_command', async () => {
    try {
      const {data} = await apiClient.get<{enabled: boolean}>('/api/characters-v3/equipment-authority');
      if (typeof data?.enabled !== 'boolean') throw Error('Некорректный ответ сервера о смене экипировки');
      return data;
    } catch (error) {
      // A new frontend may be deployed before the additive capability route.
      // Auth/network failures must not silently select another authority.
      if (requestStatus(error) === 404) return {enabled: false};
      throw error;
    }
  }),
  postEquipmentIntent: (request: CharacterEquipmentIntentRequest): Promise<CharacterRuntimeCommandResponse> => characterV3Request('runtime_command', async () => {
    const {kind: _kind, character_id, ...intent} = request;
    const {data} = await apiClient.post<CharacterRuntimeCommandResponse>(`/api/characters-v3/${character_id}/equipment-commands`, intent);
    return data;
  }),
  moveItems: (characterId:string, request:{
    command_id:string; expected_runtime_revision:number; lines:InventoryLine[]; container_id:string; direction:'in'|'out';
    roguelike_run_id?:string; expected_run_revision?:number;
  }):Promise<CharacterRuntimeCommandResponse> => characterV3Request('runtime_command',async()=>{
    const {data}=await apiClient.post<CharacterRuntimeCommandResponse>(`/api/characters-v3/${characterId}/inventory-moves`,request);
    return data;
  }),
  sellItem: (characterId:string,request:{command_id:string;expected_runtime_revision:number} & (
    {card_id:string;quantity:number}|{lines:InventoryLine[];expected_copper:number}
  )):Promise<ForgeCharacter> => characterV3Request('runtime_command',async()=>{
    const {data}=await apiClient.post<{character:ForgeCharacter;replayed:boolean;command_id:string}>(`/api/characters-v3/${characterId}/item-sales`,request);
    if(data.command_id!==request.command_id||data.character?.id!==characterId||data.character.runtime_revision!==request.expected_runtime_revision+1||typeof data.replayed!=='boolean') {
      throw Error('Не удалось проверить подтверждение продажи');
    }
    if(data.replayed){
      // A failure to refresh after an accepted POST is not a rejection of it.
      try{
        const latest=await apiClient.get<ForgeCharacter>(`/api/characters-v3/${characterId}`);
        if(latest.data.id===characterId && (latest.data.runtime_revision??-1)>=data.character.runtime_revision)return latest.data;
      }catch{ /* retain the accepted command for reconciliation */ }
      throw Error('Продажа подтверждена. Повторите запрос для обновления листа');
    }
    return data.character;
  }),
  list: (): Promise<ForgeCharacter[]> => cached(
    '/api/characters-v3',
    0,
    () => characterV3Request('list', async () => {
      const { data } = await apiClient.get<ForgeCharacter[]>('/api/characters-v3');
      return data ?? [];
    }),
  ),
  listPreviews: (): Promise<ForgeCharacterPreview[]> => cached(
    '/api/characters-v3?fields=preview',
    0,
    () => characterV3Request('list', async () => {
      const { data } = await apiClient.get<ForgeCharacterPreview[]>('/api/characters-v3', {
        params: { fields: 'preview' },
      });
      return data ?? [];
    }),
  ),
  get: (id: string): Promise<ForgeCharacter> => characterV3Request('get', async () => {
    const { data } = await apiClient.get<ForgeCharacter>(`/api/characters-v3/${id}`);
    return data;
  }),
  create: (payload: SaveForgeCharacterRequest): Promise<ForgeCharacter> => characterV3Request('create', async () => {
    const { data } = await apiClient.post<ForgeCharacter>('/api/characters-v3', payload);
    return data;
  }),
	update: (id: string, payload: SaveForgeCharacterRequest, roguelikeRunId?: string): Promise<ForgeCharacter> => characterV3Request('update', async () => {
		const path = `/api/characters-v3/${id}`;
		const response = roguelikeRunId
			? await apiClient.put<ForgeCharacter>(path, payload, {
				headers: { 'X-Roguelike-Run-ID': roguelikeRunId, 'X-Roguelike-Intent': 'level_up' },
			})
			: await apiClient.put<ForgeCharacter>(path, payload);
		const { data } = response;
	return data;
  }),
  remove: (id: string): Promise<void> => characterV3Request('delete', async () => {
    await apiClient.delete(`/api/characters-v3/${id}`);
  }),
  getEvents: (characterId: string): Promise<CharacterEventRow[]> => characterV3Request('read_events', async () => {
    const { data } = await apiClient.get<CharacterEventRow[]>(`/api/characters-v3/${characterId}/events`);
    return data ?? [];
  }),
  postEvents: (characterId: string, events: CreateCharacterEventItem[]): Promise<CharacterEventRow[]> => characterV3Request('write_events', async () => {
    const payload = { events: withClientEventIds(events) };
    const { data } = await apiClient.post<CharacterEventRow[]>(`/api/characters-v3/${characterId}/events`, payload);
    return data ?? [];
  }),
	patchRuntime: (
		characterId: string,
		payload: PatchCharacterRuntimeRequest,
		roguelike?: { runId: string; intent: RoguelikeCharacterIntent },
	): Promise<ForgeCharacter> => characterV3Request('runtime', async () => {
		const context = roguelike ?? activeRoguelikeCampContext();
		const path = `/api/characters-v3/${characterId}/runtime`;
		const response = context
			? await apiClient.patch<ForgeCharacter>(path, payload, {
				headers: { 'X-Roguelike-Run-ID': context.runId, 'X-Roguelike-Intent': context.intent },
			})
			: await apiClient.patch<ForgeCharacter>(path, payload);
		const { data } = response;
	return data;
  }),
  postRuntimeCommand: (
    payload: CharacterRuntimeCommandRequest,
    options?: { preserveRoguelikeContext?: boolean },
  ): Promise<CharacterRuntimeCommandResponse> => characterV3Request('runtime_command', async () => {
    const { data } = await apiClient.post<CharacterRuntimeCommandResponse>(
      '/api/characters-v3/runtime-commands',
      !options?.preserveRoguelikeContext && activeRunId() && !payload.roguelike_run_id
        ? { ...payload, roguelike_run_id: activeRunId(), roguelike_intent: 'camp' }
        : payload,
    );
      if (!data.replayed) playCommittedEvents(payload.events.map(e=>e.payload),data.command_id);
      notifyRunUpdated();
    return data;
  }),
  uploadAvatar: (characterId: string, file: File): Promise<string> => characterV3Request('update', async () => {
    const body = new FormData();
    body.append('image', file);
    const { data } = await apiClient.post<{ success: boolean; image_url: string }>(
      `/api/characters-v3/${characterId}/avatar`,
      body,
      { headers: { 'Content-Type': 'multipart/form-data' } },
    );
    return data.image_url;
  }),
};

export interface PatchCharacterRuntimeRequest {
  expected_runtime_revision?: number;
  current_hp?: number;
  max_hp?: number;
  equipment?: Record<string, string | null>;
  inventory_items?: Array<{ card_id: string; qty: number; container_id?: string }>;
  resources?: Record<string, number>;
  max_resources?: Record<string, number>;
  active_effects?: unknown[];
  turn_state?: Record<string, unknown>;
  currency?: Record<string, number>;
}

export interface CharacterRuntimeCommandRulesetRef {
  system_id: string;
  release_id: string;
  content_hash: string;
  errata_version: string;
}

export type CharacterRuntimeCommandPatch = Pick<
  PatchCharacterRuntimeRequest,
  | 'current_hp'
  | 'equipment'
  | 'inventory_items'
  | 'resources'
  | 'max_resources'
  | 'active_effects'
  | 'turn_state'
  | 'currency'
>;

export interface CharacterRuntimeCommandParticipant {
  character_id: string;
  expected_runtime_revision: number;
  patch: CharacterRuntimeCommandPatch;
}

export interface CharacterRuntimeCommandEvent {
  character_id: string;
  type: EngineEvent['type'];
  payload: EngineEvent;
}

export interface CharacterRuntimeCommandRequest {
  command_id: string;
	roguelike_run_id?: string;
  roguelike_intent?: 'camp' | 'combat';
  ruleset_ref: CharacterRuntimeCommandRulesetRef;
  participants: CharacterRuntimeCommandParticipant[];
  events: CharacterRuntimeCommandEvent[];
}

/** Persist this exact identity-only request before sending. Resources, random
 * outcomes and compiled rules are server outputs on this path. */
export interface CharacterEquipmentIntentRequest {
  kind: 'equipment_intent';
  character_id: string;
  command_id: string;
  expected_runtime_revision: number;
  roguelike_run_id?: string;
  expected_run_revision?: number;
  operation: {equip: string} | {unequip: string};
}

export type SheetEquipmentPendingRequest = CharacterRuntimeCommandRequest | CharacterEquipmentIntentRequest;

export interface CharacterRuntimeCommandResponse {
  command_id: string;
  replayed: boolean;
  participants: Array<{
    character_id: string;
    runtime_revision: number;
    character: ForgeCharacter;
  }>;
}
