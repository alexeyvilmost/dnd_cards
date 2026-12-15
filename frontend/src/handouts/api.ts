import { apiClient } from '../api/client';
import type { HandoutDocument, HandoutRecord } from './model';
export const handoutsApi = {
  async list(params: { search?: string; mine?: boolean; page?: number; format?: string; visibility?: string; source?: string } = {}) { return (await apiClient.get<{ handouts: HandoutRecord[]; total: number; page: number }>('/api/handouts',{params})).data; },
  async get(id: string) { return (await apiClient.get<HandoutRecord>(`/api/handouts/${encodeURIComponent(id)}`)).data; },
  async save(document: HandoutDocument, visibility: boolean, record?: HandoutRecord | null) {
    const body={document,public:visibility,revision:record?.revision};
    return (record ? await apiClient.put<HandoutRecord>(`/api/handouts/${record.id}`,body) : await apiClient.post<HandoutRecord>('/api/handouts',body)).data;
  },
  async remove(id: string) { await apiClient.delete(`/api/handouts/${id}`); },
};
