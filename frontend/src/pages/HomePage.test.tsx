// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import HomePage from './HomePage';
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: null, logout: vi.fn() }) }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
 vi.unstubAllEnvs();
 delete document.documentElement.dataset.campaigns;
});
it.each([undefined, '0', '1', 'invalid'])('only advertises campaigns with a deployed opt-in (%s)', async flag => {
 vi.stubEnv('DEV', false);
 if (flag !== undefined) document.documentElement.dataset.campaigns = flag;
 const node = document.createElement('div'); const root = createRoot(node);
 try {
  await act(async () => { root.render(<MemoryRouter><HomePage /></MemoryRouter>); });
  const enabled = flag === '1';
  expect(node.querySelectorAll('.home-tile')).toHaveLength(enabled ? 4 : 3);
  expect(Boolean(node.querySelector('header a[href="/campaigns"]'))).toBe(enabled);
  expect(Boolean(node.querySelector('.home-tile-campaigns[href="/campaigns"]'))).toBe(enabled);
  expect(Boolean(node.querySelector('.home-tiles-with-campaigns'))).toBe(enabled);
 } finally { await act(async () => root.unmount()); }
});
it('offers four illustrated destinations and unified character categories', async () => {
 const node = document.createElement('div'); const root = createRoot(node);
 await act(async () => { root.render(<MemoryRouter><HomePage /></MemoryRouter>); });
 expect(node.querySelectorAll('.home-tile')).toHaveLength(4);
 expect(node.querySelectorAll('.home-tile-art')).toHaveLength(4);
 expect(node.querySelector('.home-tile-campaigns[href="/campaigns"]')).not.toBeNull();
 expect(node.querySelector('.home-tile-interactive [href="/characters-forge?tab=paper"]')).not.toBeNull();
 expect(node.querySelectorAll('.home-library-link')).toHaveLength(11);
 expect(node.querySelector('.home-library-links [href="/monsters"]')).not.toBeNull();
 for (const path of ['/monsters','/encounters','/shop/new','/image-generator','/docs/engine']) expect(node.querySelector(`header a[href="${path}"]`)).toBeNull();
 expect(node.querySelector('header a[href="/initiative"]')).not.toBeNull();
 expect(node.querySelector('header a[href="/library"]')).not.toBeNull();
 expect(node.querySelector('header a[href="/login"]')).not.toBeNull();
 await act(async () => root.unmount());
});
it.each(['/?type=spells', '/?card=old-item-id', '/?spellSchool=evocation', '/?rarity=common,rare'])('keeps old root catalog bookmark %s working', async (bookmark) => {
 const node = document.createElement('div'); const root = createRoot(node);
 await act(async () => { root.render(<MemoryRouter initialEntries={[bookmark]}><Routes><Route path="/" element={<HomePage />} /><Route path="/library" element={<p>Каталог</p>} /></Routes></MemoryRouter>); });
 expect(node.textContent).toBe('Каталог');
 await act(async () => root.unmount());
});
