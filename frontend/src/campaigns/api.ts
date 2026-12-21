import { newRequestId } from '../api/requestId';
import { readPersistedAuthToken } from '../api/authSession';
import { parseSessionBoardInvite } from './sessionBoardInvite';
import type { Campaign, CampaignFile, CampaignView, FileKind, RollResult, SessionRoll } from './types';

const BASE = '/campaigns-api';
export class CampaignError extends Error { constructor(message: string, public status: number) { super(message); } }
async function decode<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new CampaignError(data.error || 'Не удалось связаться с сервисом кампаний. Повторите запрос.', response.status);
  }
  if (response.status === 204) return undefined as T;
  try {
    return await response.json();
  } catch {
    throw new CampaignError('Не удалось получить данные кампаний. Попробуйте ещё раз.', response.status);
  }
}
export function invitationURL(origin: string, secret: string) {
  if (!/^[\w-]{43}$/.test(secret)) throw new CampaignError('Некорректное приглашение', 400);
  return origin + '/campaigns/share#' + secret;
}

export async function exchangeInvitation(secret: string) {
  if (!/^[\w-]{43}$/.test(secret)) throw new CampaignError('Нужна полная ссылка приглашения', 400);
  const response = await fetch(BASE + '/public/session', {
    method: 'POST', credentials: 'same-origin', redirect: 'error', referrerPolicy: 'no-referrer',
    headers: { Authorization: 'Bearer ' + secret },
  });
  const { id } = await decode<{ id: string }>(response);
  if (!/^[a-f0-9]{32}$/.test(id)) throw new CampaignError('Не удалось открыть приглашение', 502);
  return '/public/' + id;
}

async function request<T>(path: string, method = 'GET', body?: unknown, retry = true): Promise<T> {
  const guest = path.startsWith('/public/');
  const token = guest ? null : readPersistedAuthToken();
  const response = await fetch(BASE + path, { method, credentials: 'same-origin', redirect: 'error', referrerPolicy: 'no-referrer',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(guest && method === 'POST' ? { 'X-Campaign-Guest': '1' } : {}),
      ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
  if (response.status === 401 && guest && retry && typeof window !== 'undefined') {
    const refreshed = await exchangeInvitation(parseSessionBoardInvite(window.location.hash)?.secret ?? '');
    if (path === refreshed || path.startsWith(refreshed + '/')) return request<T>(path, method, body, false);
  }
  return decode<T>(response);
}
export const campaignsApi = {
  list: () => request<Campaign[]>('/campaigns'),
  create: (name: string, description: string) => request<Campaign>('/campaigns', 'POST', { id: newRequestId(), name, description }),
  view: (scope: string) => request<CampaignView>(scope),
  file: (scope: string, id: string) => request<CampaignFile>(`${scope}/files/${id}`),
  save: (scope: string, file: CampaignFile) => request<CampaignFile>(`${scope}/files/${file.id}`, 'PUT', file),
  createFile: (scope: string, name: string, kind: FileKind, parent_id: string | null, content = {}, icon?: string | null) => request<CampaignFile>(`${scope}/files`, 'POST', { id: newRequestId(), name, kind, parent_id, content, icon }),
  remove: (scope: string, file: CampaignFile) => request<void>(`${scope}/files/${file.id}`, 'DELETE', { revision: file.revision }),
  upload: (scope: string, file: File, kind: FileKind, parent: string | null) => {
    const form = new FormData(); form.append('kind', kind); form.append('name', kind === 'page' ? file.name.replace(/\.md$/i, '') : file.name);
    if (parent) form.append('parent_id', parent); form.append('file', file);
    return request<CampaignFile>(`${scope}/upload`, 'POST', form);
  },
  share: (scope: string, file_id: string | null) => request<{ token: string }>(`${scope}/shares`, 'POST', { file_id }),
  shareFog: (scope: string, file_id: string, map_id: string, revision: number, cells: number[]) =>
    request<{ token: string }>(`${scope}/shares/fog`, 'POST', { file_id, map_id, revision, cells }),
  revoke: (scope: string, file_id: string | null) => request<void>(`${scope}/shares`, 'DELETE', { file_id }),
  roll: (scope: string, fid: string, formula: string, command_id: string, shared = false) => request<RollResult>(`${scope}/files/${fid}/rolls`, 'POST', { formula, command_id, shared }),
  sessionRolls: (scope: string, fid: string) => request<SessionRoll[]>(`${scope}/files/${fid}/rolls`),
  versions: (scope: string, fid: string) => request<{ revision: number; created_at: string }[]>(`${scope}/files/${fid}/versions`),
  version: (scope: string, fid: string, revision: number) => request<CampaignFile>(`${scope}/files/${fid}/versions/${revision}`),
  media: (scope: string, fid: string, preview = false) => `${BASE}${scope}/files/${fid}/media${preview ? '?preview=1' : ''}`,
  tile: (scope: string, fid: string, level: number, x: number, y: number) => `${BASE}${scope}/files/${fid}/tiles/${level}/${x}/${y}`,
};
