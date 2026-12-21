// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../App';
import { campaignsEnabled, discoverCampaigns } from './availability';

vi.mock('../audio/AudioDirector', () => ({default: () => null}));
vi.mock('../mobile/MobileSuggestion', () => ({default: () => null}));
vi.mock('../components/CharacterV3AccessNotice', () => ({default: () => null}));
vi.mock('../pages/NotFound', () => ({default: () => <main>unavailable</main>}));
vi.mock('../pages/Login', () => ({default: () => <main>login</main>}));
vi.mock('./CampaignsPage', () => ({default: () => <main>campaigns</main>}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.campaigns;
});

it.each([[3, true], [4, true], [2, false], [5, false]] as const)('checks readable campaign schema %s', async (schema, expected) => {
  vi.stubEnv('DEV', false);
  document.documentElement.dataset.campaigns = 'detect';
  vi.stubGlobal('fetch', async () => Response.json({status:'ok', service:'campaigns', schema, database:'ok', enabled:true}));
  await discoverCampaigns();
  expect(campaignsEnabled()).toBe(expected);
});

it.each([
  ['0', true, 'ok', false], ['detect', false, 'ok', false], ['detect', true, 'error', false], ['detect', true, 'ok', true],
] as const)('checks explicit enablement and the SQLite probe (%s, %s, %s)', async (mode, enabled, database, expected) => {
  vi.stubEnv('DEV', false);
  document.documentElement.dataset.campaigns = mode;
  const probe = vi.fn(async () => Response.json({status:'ok', service:'campaigns', schema:3, database, enabled}));
  vi.stubGlobal('fetch', probe);
  await discoverCampaigns();
  expect(probe).toHaveBeenCalledTimes(mode === 'detect' ? 1 : 0);
  expect(campaignsEnabled()).toBe(expected);
});

it.each([
  ['0', '/campaigns', 'unavailable'],
  ['0', '/campaigns/share/demo', 'unavailable'],
  ['0', '/campaigns/demo?file=overview', 'unavailable'],
  ['1', '/campaigns', 'campaigns'],
  ['1', '/campaigns/share/demo', 'campaigns'],
  ['1', '/campaigns/share#demo', 'campaigns'],
  ['0', '/campaigns/share#demo', 'unavailable'],
  ['1', '/campaigns/demo?file=overview', 'login'],
])('campaigns %s, direct URL %s resolves to %s for guests', async (flag, url, expected) => {
  vi.stubEnv('DEV', false);
  document.documentElement.dataset.campaigns = flag;
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={[url]}><App /></MemoryRouter>));
    expect(container.textContent).toContain(expected);
  } finally { await act(async () => root.unmount()); }
});
