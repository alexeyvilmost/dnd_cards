// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Markdown from './Markdown';
import { campaignsApi } from './api';
vi.mock('../components/EntityReferences', () => ({ ReferenceItem: () => <span>Canonical entity</span> }));
vi.mock('./api', () => ({ campaignsApi: { roll: vi.fn(), media: (_scope: string, id: string) => `/media/${id}` } }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let node: HTMLDivElement, root: Root;
beforeEach(() => { node = document.createElement('div'); root = createRoot(node); localStorage.clear(); vi.clearAllMocks(); });
afterEach(async () => { await act(async () => root.unmount()); });
async function render(text: string, guest = false) {
  await act(async () => root.render(<Markdown text={text} guest={guest} scope="/c/test" fileId="page" files={[]} onNavigate={() => {}} />));
}
it('renders quotes but omits nested and unclosed secrets for a guest', async () => {
  await render('> Public quote\n\n:::secret\nPrivate\n:::secret\nNested\n:::\n:::\n\nPublic\n\n:::secret\nUnclosed', true);
  expect(node.querySelector('blockquote')?.textContent).toContain('Public quote');
  expect(node.textContent).toContain('Public');
  for (const secret of ['Private', 'Nested', 'Unclosed']) expect(node.textContent).not.toContain(secret);
});
it('keeps dangerous HTML inert and handles malformed encoded formulas without crashing', async () => {
  await render('<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\n[bad](roll:%ZZ)');
  expect(node.querySelector('script')).toBeNull();
  expect(node.querySelector('a[href^="javascript:"]')).toBeNull();
  expect(node.textContent).toContain('Некорректная формула');
});
it('recovers the same pending roll command across a remount and retains its result', async () => {
  const roll = vi.mocked(campaignsApi.roll);
  roll.mockRejectedValueOnce(new Error('Network unavailable'));
  await render('{{roll:2d6 + 3}}');
  await act(async () => node.querySelector<HTMLButtonElement>('button')!.click());
  const command = roll.mock.calls[0][3];
  await act(async () => root.unmount()); root = createRoot(node);
  await render('{{roll:2d6 + 3}}');
  roll.mockResolvedValueOnce({ total: 10, dice: [{ sides: 6, result: 3 }, { sides: 6, result: 4 }], text: '2d6 + 3', command_id: command, created_at: new Date().toISOString() });
  await act(async () => node.querySelector<HTMLButtonElement>('button')!.click());
  expect(roll.mock.calls[1][3]).toBe(command);
  await act(async () => root.unmount()); root = createRoot(node);
  await render('{{roll:2d6 + 3}}');
  expect(node.textContent).toContain('= 10');
  expect(roll).toHaveBeenCalledTimes(2);
});
it('keeps matching formulas on different pages independent when navigating', async () => {
  localStorage.setItem('campaign-roll:/c/test:first:1d6', JSON.stringify({ result: { total: 5, dice: [{ sides: 6, result: 5 }], text: '1d6', command_id: 'first-command', created_at: '2026-10-15' } }));
  const navigate = async (fileId: string) => { await act(async () => root.render(<Markdown text="{{roll:1d6}}" scope="/c/test" fileId={fileId} files={[]} onNavigate={() => {}} />)); };
  await navigate('first'); expect(node.textContent).toContain('= 5');
  await navigate('second'); expect(node.textContent).not.toContain('= 5');
  await navigate('first'); expect(node.textContent).toContain('= 5');
  expect(campaignsApi.roll).not.toHaveBeenCalled();
});
