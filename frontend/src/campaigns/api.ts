import { readPersistedAuthToken } from '../api/authSession';
import type { Campaign, CampaignFile, CampaignView, FileKind, RollResult } from './types';

const BASE = '/campaigns-api';
export class CampaignError extends Error { constructor(message: string, public status: number) { super(message); } }
async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const token = readPersistedAuthToken();
  const response = await fetch(BASE + path, { method, credentials: 'same-origin',
    headers: { ...(token && !path.startsWith('/public/') ? { Authorization: `Bearer ${token}` } : {}), ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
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
export const campaignsApi = {
  list: () => request<Campaign[]>('/campaigns'),
  create: (name: string, description: string) => request<Campaign>('/campaigns', 'POST', { id: crypto.randomUUID(), name, description }),
  view: (scope: string) => request<CampaignView>(scope),
  file: (scope: string, id: string) => request<CampaignFile>(`${scope}/files/${id}`),
  save: (scope: string, file: CampaignFile) => request<CampaignFile>(`${scope}/files/${file.id}`, 'PUT', file),
  createFile: (scope: string, name: string, kind: FileKind, parent_id: string | null, content = {}, icon?: string | null) => request<CampaignFile>(`${scope}/files`, 'POST', { id: crypto.randomUUID(), name, kind, parent_id, content, icon }),
  remove: (scope: string, file: CampaignFile) => request<void>(`${scope}/files/${file.id}`, 'DELETE', { revision: file.revision }),
  upload: (scope: string, file: File, kind: FileKind, parent: string | null) => {
    const form = new FormData(); form.append('kind', kind); form.append('name', kind === 'page' ? file.name.replace(/\.md$/i, '') : file.name);
    if (parent) form.append('parent_id', parent); form.append('file', file);
    return request<CampaignFile>(`${scope}/upload`, 'POST', form);
  },
  share: (scope: string, file_id: string | null) => request<{ token: string }>(`${scope}/shares`, 'POST', { file_id }),
  revoke: (scope: string, file_id: string | null) => request<void>(`${scope}/shares`, 'DELETE', { file_id }),
  roll: (scope: string, fid: string, formula: string, command_id: string) => request<RollResult>(`${scope}/files/${fid}/rolls`, 'POST', { formula, command_id }),
  rolls: (scope: string, fid: string) => request<RollResult[]>(`${scope}/files/${fid}/rolls`),
  versions: (scope: string, fid: string) => request<{ revision: number; created_at: string }[]>(`${scope}/files/${fid}/versions`),
  version: (scope: string, fid: string, revision: number) => request<CampaignFile>(`${scope}/files/${fid}/versions/${revision}`),
  media: (scope: string, fid: string, preview = false) => `${BASE}${scope}/files/${fid}/media${preview ? '?preview=1' : ''}`,
  tile: (scope: string, fid: string, level: number, x: number, y: number) => `${BASE}${scope}/files/${fid}/tiles/${level}/${x}/${y}`,
};
