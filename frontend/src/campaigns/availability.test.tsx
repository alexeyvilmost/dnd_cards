// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../App';

vi.mock('../audio/AudioDirector', () => ({default: () => null}));
vi.mock('../mobile/MobileSuggestion', () => ({default: () => null}));
vi.mock('../components/CharacterV3AccessNotice', () => ({default: () => null}));
vi.mock('../pages/NotFound', () => ({default: () => <main>unavailable</main>}));
vi.mock('../pages/Login', () => ({default: () => <main>login</main>}));
vi.mock('./CampaignsPage', () => ({default: () => <main>campaigns</main>}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
  vi.unstubAllEnvs();
  delete document.documentElement.dataset.campaigns;
});

it.each([
  ['0', '/campaigns', 'unavailable'],
  ['0', '/campaigns/share/demo', 'unavailable'],
  ['0', '/campaigns/demo?file=overview', 'unavailable'],
  ['1', '/campaigns', 'campaigns'],
  ['1', '/campaigns/share/demo', 'campaigns'],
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
