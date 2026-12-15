import { generateImageRequest } from './imageJobs';
import type { CatalogPageQuery } from './catalogReview';
import axios from 'axios';
import {clientPerformanceEnabled, emitClientPerformance, numericServerPerformance} from './performanceTelemetry';
import { bustPrefix } from './apiCache';
import {createCatalogMutationScope} from './catalogMutationScope';
import { readPersistedAuthToken, signalUnauthorized } from './authSession';
import { cachedCatalogRead as cached, cachedItemRead, cachedItemBatch } from './ownedItemCache';
import { shouldAttachAuthToken } from './authPolicy';
import { imageAPIError } from './imageErrors';
import { newRequestId, safeRequestId } from './requestId';
import {
  isTransientReadFailure,
  SAFE_READ_MAX_ATTEMPTS,
  waitForSafeReadRetry,
} from './readRetry';
import type { 
  Card, 
  CreateCardRequest, 
  UpdateCardRequest, 
  CardsResponse,
  GenerateImageRequest,
  ExportCardsRequest,
  Action,
  CreateActionRequest,
  UpdateActionRequest,
  ActionsResponse,
  PassiveEffect,
  CreatePassiveEffectRequest,
  UpdatePassiveEffectRequest,
  PassiveEffectsResponse,
  Spell,
  CreateSpellRequest,
  UpdateSpellRequest,
  SpellsResponse,
  Feat,
  CreateFeatRequest,
  UpdateFeatRequest,
  FeatsResponse,
  Background,
  CreateBackgroundRequest,
  UpdateBackgroundRequest,
  BackgroundsResponse,
  Race,
  CreateRaceRequest,
  UpdateRaceRequest,
  RacesResponse,
  CharacterClass,
  CreateClassRequest,
  UpdateClassRequest,
  ClassesResponse,
  ResourceDefinition,
  ResourcesResponse,
  CreateResourceRequest,
  UpdateResourceRequest,
  Variable,
  VariablesResponse,
  CreateVariableRequest,
  UpdateVariableRequest,
  Concept,
  ConceptsResponse,
  CreateConceptRequest,
  UpdateConceptRequest
} from '../types';

// Production is served through a same-origin reverse proxy (`/api/*`).  This
// keeps the browser bundle independent from a particular hosting provider and
// removes CORS from the normal production path.  Development still defaults to
// the standalone local backend; live tests can override either mode explicitly.
// A configured "/" explicitly selects the same-origin proxy in development.
// Normalize it after choosing the default so fetch never builds "//api/...".
const configuredApiBaseUrl = import.meta.env.VITE_API_URL?.trim();
export const API_BASE_URL = (configuredApiBaseUrl
  || (import.meta.env.DEV ? 'http://localhost:8080' : '')).replace(/\/+$/, '');

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

const requestStarts = new WeakMap<object, number>();
function finishRequestTiming(config: object | undefined, headers: Record<string, unknown> | undefined, status: number) {
  if (!config) return;
  const start = requestStarts.get(config);
  if (start === undefined) return;
  requestStarts.delete(config);
  emitClientPerformance('api_response', {duration_ms: performance.now() - start, status,
    ...numericServerPerformance(headers?.['x-performance-metrics'])}, String(headers?.['x-request-id'] ?? ''));
}

function catalogListCacheKey(path: string, params?: object): string {
  const query = Object.entries(params ?? {})
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join('&');
  return query ? `${path}?${query}` : path;
}

/**
 * Normalized transport error.  Keeping the HTTP status is important for
 * feature adapters that need to distinguish an expired session (401) from an
 * authenticated-but-forbidden operation (403) without depending on Axios'
 * private response shape.
 */
export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
    readonly field?: string,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

export function formatRequestError(message: string, error: unknown): string {
  const id = error instanceof ApiRequestError ? safeRequestId(error.requestId) : undefined;
  return id ? `${message} Номер запроса: ${id}` : message;
}

// Интерцептор для добавления токена авторизации
apiClient.interceptors.request.use(
  (config) => {
    if (!safeRequestId(config.headers.get('X-Request-ID'))) {
      config.headers.set('X-Request-ID', newRequestId(), true);
    }
    if (clientPerformanceEnabled()) {
      config.headers['X-Performance-Trace'] = '1';
      requestStarts.set(config, performance.now());
    }
    const token = readPersistedAuthToken();
    if (token && shouldAttachAuthToken(config.method, config.url)) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

const runtimeCatalogUnchanged = createCatalogMutationScope();
// Интерцептор для обработки ошибок
apiClient.interceptors.response.use(
  (response) => {
    finishRequestTiming(response.config, response.headers, response.status);
    // B7: любой успешный не-GET сбрасывает кэш затронутой сущности
    // (напр. PUT /api/cards/<id> → сброс префикса '/api/cards') — правки видны сразу.
    const method = (response.config.method || 'get').toLowerCase();
    const requestURL = response.config.url || '';
    const runtimeOnly = runtimeCatalogUnchanged({method, url: requestURL, data: response.data, session: readPersistedAuthToken()});
    const referencePreview = /\/api\/entity-references\/[^/]+\/preview$/.test(requestURL);
    if (method !== 'get' && !referencePreview) {
      const m = (response.config.url || '').match(/\/api\/[^/?]+/);
      if (m) bustPrefix(m[0], runtimeOnly);
      // A mechanic edit changes reverse references in catalogs of other types.
      if (/\/api\/(cards|actions|effects|spells|feats|backgrounds|races|classes|resources|variables|concepts|monsters|passive-presentations|entity-references)(?:\/|$)/.test(requestURL)) bustPrefix('/api/');
    }
    return response;
  },
  async (error) => {
    finishRequestTiming(error.config, error.response?.headers, error.response?.status ?? 0);
    const status = typeof error.response?.status === 'number'
      ? error.response.status
      : undefined;
    const config = error.config as (typeof error.config & { __dndSafeReadAttempts?: number }) | undefined;
    const completedAttempts = config?.__dndSafeReadAttempts ?? 1;
    if (config
      && completedAttempts < SAFE_READ_MAX_ATTEMPTS
      && isTransientReadFailure(config.method, status)) {
      config.__dndSafeReadAttempts = completedAttempts + 1;
      await waitForSafeReadRetry(completedAttempts);
      return apiClient.request(config);
    }
    if (status === 401) {
      signalUnauthorized();
    }
    const responseData = error.response?.data;
    const requestId = safeRequestId(responseData?.request_id)
      ?? safeRequestId(error.response?.headers?.['x-request-id'])
      ?? safeRequestId(config?.headers?.get?.('X-Request-ID'));
    if (/\/api\/cards\/generate-image(?:[?#]|$)/.test(config?.url || '')) {
      throw imageAPIError(status, responseData, requestId, error.code);
    }
    const responseMessage = typeof responseData?.error === 'string'
      ? responseData.error
      : null;
    throw new ApiRequestError(
      responseMessage || 'Произошла ошибка при выполнении запроса',
      status,
      typeof responseData?.code === 'string' ? responseData.code : undefined,
      typeof responseData?.field === 'string' ? responseData.field : undefined,
      requestId,
    );
  }
);

// Both batch projections recheck current visibility. Display reads also include
// canonical reference metadata; runtime reads stay free of derived metadata.
async function readExactCards(route: string, ids: readonly string[], fallback = (id: string) => cardsApi.getCard(id)): Promise<Card[]> {
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    if (unique.length > 128) throw new Error('Слишком много предметов в одном запросе');
    const canonicalIds = [...unique].sort();
    const rows = await cachedItemRead(`${route}?ids=${canonicalIds.join(',')}`, async () => {
      let loaded: Card[];
      try {
        loaded = (await apiClient.get<{cards: Card[]}>(route, {params: {ids: canonicalIds.join(',')}})).data.cards;
      } catch (error) {
        // Older backend versions have no additive route. Missing/private rows on
        // the new endpoint have their own code and must not trigger a fallback.
        if (!(error instanceof ApiRequestError) || error.status !== 404 || error.code) throw error;
        loaded = await Promise.all(canonicalIds.map(fallback));
      }
      const expected = new Set(canonicalIds);
      if (!Array.isArray(loaded) || loaded.some(row => !row?.id || !expected.delete(row.id)) || expected.size) {
        throw new Error('Каталог не вернул точный список предметов');
      }
      return loaded;
    });
    // Pending requests share an identity-scoped ID set, but each consumer keeps
    // its requested order. Completed private reads are never retained.
    const byId = new Map(rows.map(row => [row.id, row]));
    return unique.map(id => byId.get(id)!);
}

export const cardsApi = {
  getCardsByIds: (ids: readonly string[]): Promise<Card[]> => readExactCards('/api/cards/runtime/resolve', ids),
  getDisplayCardsByIds: (ids: readonly string[]): Promise<Card[]> => {
    const unique = [...new Set(ids)];
    if (unique.length > 128) return Promise.reject(Error('Слишком много предметов в одном запросе'));
    return cachedItemBatch(unique.map(id => `/api/cards/${id}`), paths => readExactCards(
      '/api/cards/resolve', paths.map(path => path.slice('/api/cards/'.length)),
      // This group already owns the individual pending keys; direct fallback
      // avoids waiting on itself when an older backend lacks the batch route.
      async id => (await apiClient.get<Card>(`/api/cards/${id}`)).data,
    ));
  },
  // Runtime-only additions; CardLibrary must continue to use the public list.
  getMyItemCatalog: async (params: { page: number; limit: number; fields: 'list' }): Promise<CardsResponse> => {
    const response = await apiClient.get<CardsResponse>('/api/my-item-catalog', { params });
    return response.data;
  },
  // Получение списка карточек
  getCards: async (params?: {
    page?: number;
    limit?: number;
    rarity?: string;
    properties?: string;
    search?: string;
    slot?: string;
    armor_type?: string;
    sort_by?: string;
    template_only?: boolean;
    exclude_template_only?: boolean;
    fields?: 'list';
  }): Promise<CardsResponse> => cachedItemRead(
    catalogListCacheKey('/api/cards', params),
    async () => {
      const response = await apiClient.get<CardsResponse>('/api/cards', { params });
      return response.data;
    },
  ),

  // Получение карточки по ID
  getCard: async (id: string): Promise<Card> =>
    cachedItemRead(`/api/cards/${id}`, async () => {
      const response = await apiClient.get<Card>(`/api/cards/${id}`);
      return response.data;
    }),

  // Создание новой карточки
  createCard: async (data: CreateCardRequest): Promise<Card> => {
    const response = await apiClient.post<Card>('/api/cards', data);
    return response.data;
  },

  // Обновление карточки
  updateCard: async (id: string, data: UpdateCardRequest): Promise<Card> => {
    const response = await apiClient.put<Card>(`/api/cards/${id}`, data);
    return response.data;
  },

  // Удаление карточки
  deleteCard: async (id: string): Promise<void> => {
    await apiClient.delete(`/api/cards/${id}`);
  },

  // Генерация изображения
  generateImage: async (data: GenerateImageRequest, options: { signal?: AbortSignal } = {}): Promise<{ image_url: string; message: string }> => {
    return generateImageRequest(apiClient, '/api/cards/generate-image', data, options);
  },

  // Экспорт карточек
  exportCards: async (data: ExportCardsRequest): Promise<{ cards: Card[]; message: string }> => {
    const response = await apiClient.post<{ cards: Card[]; message: string }>('/api/cards/export', data);
    return response.data;
  },
};

export const actionsApi = {
  // Получение списка действий
  getActions: async (params?: {
    page?: number;
    limit?: number;
    rarity?: string;
    resource?: string;
    action_type?: string;
    type?: string;
    search?: string;
    fields?: 'list' | 'runtime';
  }): Promise<ActionsResponse> => cached(
    catalogListCacheKey('/api/actions', params),
    60_000,
    async () => {
      const response = await apiClient.get<ActionsResponse>('/api/actions', { params });
      return response.data;
    },
  ),

  // Получение действия по ID
  getAction: async (id: string): Promise<Action> =>
    cached(`/api/actions/${id}`, 60000, async () => {
      const response = await apiClient.get<Action>(`/api/actions/${id}`);
      return response.data;
    }),

  // Создание нового действия
  createAction: async (data: CreateActionRequest): Promise<Action> => {
    const response = await apiClient.post<Action>('/api/actions', data);
    return response.data;
  },

  // Обновление действия
  updateAction: async (id: string, data: UpdateActionRequest): Promise<Action> => {
    const response = await apiClient.put<Action>(`/api/actions/${id}`, data);
    return response.data;
  },

  // Удаление действия
  deleteAction: async (id: string): Promise<void> => {
    await apiClient.delete(`/api/actions/${id}`);
  },
};

export const effectsApi = {
  // Получение списка эффектов
  getEffects: async (params?: {
    page?: number;
    limit?: number;
    rarity?: string;
    effect_type?: string;
    type?: string;
    search?: string;
    fields?: 'list' | 'runtime';
    reference_state?: 'linked' | 'unlinked';
    reference_type?: string;
    reference_id?: string;
    reference_level?: string | number;
    sort_by?: string;
  }, request?: { timeoutMs?: number }): Promise<PassiveEffectsResponse> => cached(
    catalogListCacheKey('/api/effects', params),
    60_000,
    async () => {
      const response = await apiClient.get<PassiveEffectsResponse>('/api/effects', {
        params,
        ...(request?.timeoutMs != null ? { timeout: request.timeoutMs } : {}),
      });
      return response.data;
    },
  ),

  // Получение эффекта по ID
  getEffect: async (id: string): Promise<PassiveEffect> =>
    cached(`/api/effects/${id}`, 60000, async () => {
      const response = await apiClient.get<PassiveEffect>(`/api/effects/${id}`);
      return response.data;
    }),

  // Получение эффекта по card_number
  getEffectByCardNumber: async (cardNumber: string): Promise<PassiveEffect | null> => {
    try {
      // Используем прямой вызов API, чтобы избежать циклической зависимости
      const response = await apiClient.get<PassiveEffectsResponse>('/api/effects', { 
        params: { search: cardNumber, limit: 100 } 
      });
      const effect = response.data.effects.find(e => e.card_number === cardNumber);
      return effect || null;
    } catch (error) {
      console.error(`Ошибка поиска эффекта по card_number ${cardNumber}:`, error);
      return null;
    }
  },

  // Создание нового эффекта
  createEffect: async (data: CreatePassiveEffectRequest): Promise<PassiveEffect> => {
    const response = await apiClient.post<PassiveEffect>('/api/effects', data);
    return response.data;
  },

  // Обновление эффекта
  updateEffect: async (id: string, data: UpdatePassiveEffectRequest): Promise<PassiveEffect> => {
    const response = await apiClient.put<PassiveEffect>(`/api/effects/${id}`, data);
    return response.data;
  },

  // Удаление эффекта
  deleteEffect: async (id: string): Promise<void> => {
    await apiClient.delete(`/api/effects/${id}`);
  },
};

export const spellsApi = {
  // Получение списка заклинаний
  getSpells: async (params?: {
    page?: number;
    limit?: number;
    rarity?: string;
    level?: number;
    max_level?: number;
    school?: string;
    class?: string;
    subclass?: string;
    concentration?: string;
    ritual?: string;
    search?: string;
    sort_by?: string;
    fields?: 'list';
  }): Promise<SpellsResponse> => cached(
    catalogListCacheKey('/api/spells', params),
    60_000,
    async () => {
      const response = await apiClient.get<SpellsResponse>('/api/spells', { params });
      return response.data;
    },
  ),

  // Получение заклинания по ID
  getSpell: async (id: string): Promise<Spell> =>
    cached(`/api/spells/${id}`, 60000, async () => {
      const response = await apiClient.get<Spell>(`/api/spells/${id}`);
      return response.data;
    }),

  // Создание нового заклинания
  createSpell: async (data: CreateSpellRequest): Promise<Spell> => {
    const response = await apiClient.post<Spell>('/api/spells', data);
    return response.data;
  },

  // Обновление заклинания
  updateSpell: async (id: string, data: UpdateSpellRequest): Promise<Spell> => {
    const response = await apiClient.put<Spell>(`/api/spells/${id}`, data);
    return response.data;
  },

  // Удаление заклинания
  deleteSpell: async (id: string): Promise<void> => {
    await apiClient.delete(`/api/spells/${id}`);
  },
};

export const featsApi = {
  getFeats: async (params?: {
    page?: number; limit?: number; category?: string; repeatable?: string;
    ability?: string; search?: string; sort_by?: string;
    fields?: 'list';
  }): Promise<FeatsResponse> => cached(
    catalogListCacheKey('/api/feats', params),
    60_000,
    async () => {
      const response = await apiClient.get<FeatsResponse>('/api/feats', { params });
      return response.data;
    },
  ),
  getFeat: async (id: string): Promise<Feat> =>
    cached(`/api/feats/${id}`, 60000, async () => {
      const response = await apiClient.get<Feat>(`/api/feats/${id}`);
      return response.data;
    }),
  createFeat: async (data: CreateFeatRequest): Promise<Feat> => {
    const response = await apiClient.post<Feat>('/api/feats', data);
    return response.data;
  },
  updateFeat: async (id: string, data: UpdateFeatRequest): Promise<Feat> => {
    const response = await apiClient.put<Feat>(`/api/feats/${id}`, data);
    return response.data;
  },
  deleteFeat: async (id: string): Promise<void> => {
    await apiClient.delete(`/api/feats/${id}`);
  },
};

export const backgroundsApi = {
  getBackgrounds: async (params?: {
    page?: number; limit?: number; ability?: string; skill?: string;
    feat?: string; search?: string; sort_by?: string;
    fields?: 'list';
  }): Promise<BackgroundsResponse> => cached(
    catalogListCacheKey('/api/backgrounds', params),
    60_000,
    async () => {
      const response = await apiClient.get<BackgroundsResponse>('/api/backgrounds', { params });
      return response.data;
    },
  ),
  getBackground: async (id: string): Promise<Background> =>
    cached(`/api/backgrounds/${id}`, 60000, async () => {
      const response = await apiClient.get<Background>(`/api/backgrounds/${id}`);
      return response.data;
    }),
  createBackground: async (data: CreateBackgroundRequest): Promise<Background> => {
    const response = await apiClient.post<Background>('/api/backgrounds', data);
    return response.data;
  },
  updateBackground: async (id: string, data: UpdateBackgroundRequest): Promise<Background> => {
    const response = await apiClient.put<Background>(`/api/backgrounds/${id}`, data);
    return response.data;
  },
  deleteBackground: async (id: string): Promise<void> => {
    await apiClient.delete(`/api/backgrounds/${id}`);
  },
};

export const racesApi = {
  getRaces: async (params?: {
    page?: number; limit?: number; size?: string; creature_type?: string;
    search?: string; sort_by?: string;
    fields?: 'list';
  }): Promise<RacesResponse> => cached(
    catalogListCacheKey('/api/races', params),
    60_000,
    async () => {
      const response = await apiClient.get<RacesResponse>('/api/races', { params });
      return response.data;
    },
  ),
  getRace: async (id: string): Promise<Race> =>
    cached(`/api/races/${id}`, 60000, async () => {
      const response = await apiClient.get<Race>(`/api/races/${id}`);
      return response.data;
    }),
  createRace: async (data: CreateRaceRequest): Promise<Race> => {
    const response = await apiClient.post<Race>('/api/races', data);
    return response.data;
  },
  updateRace: async (id: string, data: UpdateRaceRequest): Promise<Race> => {
    const response = await apiClient.put<Race>(`/api/races/${id}`, data);
    return response.data;
  },
  deleteRace: async (id: string): Promise<void> => {
    await apiClient.delete(`/api/races/${id}`);
  },
};

export const classesApi = {
  getClasses: async (params?: {
    page?: number;
    limit?: number;
    search?: string;
    sort_by?: string;
    fields?: 'list';
  }): Promise<ClassesResponse> => cached(
    catalogListCacheKey('/api/classes', params),
    60_000,
    async () => {
      const response = await apiClient.get<ClassesResponse>('/api/classes', { params });
      return response.data;
    },
  ),
  getClass: async (id: string): Promise<CharacterClass> =>
    cached(`/api/classes/${id}`, 60000, async () => {
      const response = await apiClient.get<CharacterClass>(`/api/classes/${id}`);
      return response.data;
    }),
  createClass: async (data: CreateClassRequest): Promise<CharacterClass> => {
    const response = await apiClient.post<CharacterClass>('/api/classes', data);
    return response.data;
  },
  updateClass: async (id: string, data: UpdateClassRequest): Promise<CharacterClass> => {
    const response = await apiClient.put<CharacterClass>(`/api/classes/${id}`, data);
    return response.data;
  },
  deleteClass: async (id: string): Promise<void> => {
    await apiClient.delete(`/api/classes/${id}`);
  },
};

export const resourcesApi = {
  getResources: async (params?: CatalogPageQuery & { category?: string; fields?: 'list';tag?:string }): Promise<ResourcesResponse> => cached(
    catalogListCacheKey('/api/resources', params),
    60_000,
    async () => {
      const response = await apiClient.get<ResourcesResponse>('/api/resources', { params });
      return response.data;
    },
  ),
  getResource: async (id: string): Promise<ResourceDefinition> => cached(
    `/api/resources/${id}`,
    60_000,
    async () => {
      const response = await apiClient.get<ResourceDefinition>(`/api/resources/${id}`);
      return response.data;
    },
  ),
  createResource: async (data: CreateResourceRequest): Promise<ResourceDefinition> => {
    const response = await apiClient.post<ResourceDefinition>('/api/resources', data);
    return response.data;
  },
  updateResource: async (id: string, data: UpdateResourceRequest): Promise<ResourceDefinition> => {
    const response = await apiClient.put<ResourceDefinition>(`/api/resources/${id}`, data);
    return response.data;
  },
  deleteResource: async (id: string): Promise<void> => {
    await apiClient.delete(`/api/resources/${id}`);
  },
};

export const variablesApi = {
  getVariables: async (params?: CatalogPageQuery & { var_type?: string;tag?:string }): Promise<VariablesResponse> =>
    cached(catalogListCacheKey('/api/variables',params), 60000, async () => {
      const response = await apiClient.get<VariablesResponse>('/api/variables', { params });
      return response.data;
    }),
  getVariable: async (id: string): Promise<Variable> =>
    cached(`/api/variables/${id}`, 60000, async () => {
      const response = await apiClient.get<Variable>(`/api/variables/${id}`);
      return response.data;
    }),
  createVariable: async (data: CreateVariableRequest): Promise<Variable> => {
    const response = await apiClient.post<Variable>('/api/variables', data);
    return response.data;
  },
  updateVariable: async (id: string, data: UpdateVariableRequest): Promise<Variable> => {
    const response = await apiClient.put<Variable>(`/api/variables/${id}`, data);
    return response.data;
  },
  deleteVariable: async (id: string): Promise<void> => {
    await apiClient.delete(`/api/variables/${id}`);
  },
};

export const conceptsApi = {
  getConcepts: async (params?: CatalogPageQuery & {tag?:string}): Promise<ConceptsResponse> => {
    const response = await apiClient.get<ConceptsResponse>('/api/concepts',{params});
    return response.data;
  },
  getConcept: async (id: string): Promise<Concept> => {
    const response = await apiClient.get<Concept>(`/api/concepts/${id}`);
    return response.data;
  },
  createConcept: async (data: CreateConceptRequest): Promise<Concept> => {
    const response = await apiClient.post<Concept>('/api/concepts', data);
    return response.data;
  },
  updateConcept: async (id: string, data: UpdateConceptRequest): Promise<Concept> => {
    const response = await apiClient.put<Concept>(`/api/concepts/${id}`, data);
    return response.data;
  },
  deleteConcept: async (id: string): Promise<void> => {
    await apiClient.delete(`/api/concepts/${id}`);
  },
};

export const shopsApi = {
  createShop: async (): Promise<{ slug: string; vendors: Record<string, Card[]>; created: string }> => {
    const response = await apiClient.post('/api/shops');
    return response.data;
  },
  getShop: async (slug: string): Promise<{ slug: string; vendors: Record<string, Card[]>; created: string }> => {
    const response = await apiClient.get(`/api/shops/${slug}`);
    return response.data;
  }
};

export default apiClient;
