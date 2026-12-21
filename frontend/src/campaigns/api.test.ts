import { afterEach, describe, expect, it, vi } from 'vitest';
import { campaignsApi, CampaignError, exchangeInvitation, invitationURL } from './api';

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

  it('keeps secrets entirely out of paths, search, media, tile requests and guest roll transport', async () => {
    const secret = 'a'.repeat(43), id = 'b'.repeat(32);
    const url = new URL(invitationURL('https://example.test', secret));
    expect(url.pathname + url.search).toBe('/campaigns/share');
    expect(url.hash).toBe('#' + secret);
    const calls = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ id })));
    vi.stubGlobal('fetch', calls);
    const scope = await exchangeInvitation(secret);
    await campaignsApi.view(scope);
    await campaignsApi.roll(scope, 'game', '1d20', 'cmd', true);
    expect(scope).toBe('/public/' + id);
    expect(calls.mock.calls[0][1].headers).toEqual({ Authorization: 'Bearer ' + secret });
    expect(calls.mock.calls[1][1].headers).toEqual({});
    expect(calls.mock.calls[2][1].headers).toMatchObject({ 'X-Campaign-Guest': '1' });
    const urls = [...calls.mock.calls.map(([url]) => url), campaignsApi.media(scope, 'a'), campaignsApi.tile(scope, 'b', 0, 0, 0)];
    for (const address of urls) expect(address).not.toContain(secret);
    await expect(exchangeInvitation('invalid')).rejects.toMatchObject({ status: 400 });
  });

  it.each(['', '&board=01234567-abcd-4567-89ab-cdef01234567&invite=v1.test.' + 'x'.repeat(43)])(
    'renews a scoped cookie after expiry, retrying the same command only within its original scope', async suffix => {
    const secret = 'c'.repeat(43), id = 'd'.repeat(32);
    vi.stubGlobal('window', { location: { hash: '#' + secret + suffix } });
    const calls = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ total: 14 })));
    vi.stubGlobal('fetch', calls);
    await expect(campaignsApi.roll('/public/' + id, 'game', '1d20', 'cmd', true)).resolves.toMatchObject({ total: 14 });
    expect(calls.mock.calls[1][1].headers).toEqual({ Authorization: 'Bearer ' + secret });
    expect(calls.mock.calls[2]).toEqual(calls.mock.calls[0]);
    calls.mockReset().mockResolvedValueOnce(new Response('{}', { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'e'.repeat(32) })));
    await expect(campaignsApi.view('/public/' + id)).rejects.toMatchObject({ status: 401 });
    expect(calls).toHaveBeenCalledTimes(2);
  });
});
