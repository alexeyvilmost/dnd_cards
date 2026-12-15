import { afterEach, describe, expect, it, vi } from 'vitest';
import { campaignsApi, CampaignError } from './api';

describe('campaign service responses', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('explains an unexpected HTML response without exposing the parser error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<!doctype html>', { status: 200 })));
    await expect(campaignsApi.list()).rejects.toMatchObject({
      message: 'Не удалось получить данные кампаний. Попробуйте ещё раз.', status: 200,
    } satisfies Partial<CampaignError>);
  });

  it('retains a useful server error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'Доступ запрещён' }), { status: 403 })));
    await expect(campaignsApi.list()).rejects.toMatchObject({ message: 'Доступ запрещён', status: 403 });
  });
});
