// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MapCanvas from './MapCanvas';
import type { CampaignFile } from './types';

vi.mock('./useViewport', () => ({ useViewport: () => ({ ref: { current: null }, size: { width: 1000, height: 600 }, view: { x: 20, y: 20, scale: .5 }, zoom: vi.fn(), fit: vi.fn(), pan: {} }) }));
vi.mock('./api', () => ({ campaignsApi: { media: () => '/map.jpg', tile: () => '/tile.jpg' } }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let node: HTMLDivElement, root: Root;
const changed = vi.fn(), edit = vi.fn();
const file: CampaignFile = { id: 'map', campaign_id: 'world', parent_id: null, kind: 'map', name: 'Map', hidden: false, width: 4000, height: 2000, revision: 1, updated_at: '', content: { pins: [
  { id: 'harbor', name: 'Harbor', icon: 'anchor', color: 'blue', x: .25, y: .4, text: '', target: null, hidden: false },
  { id: 'woods', name: 'Woods', icon: 'trees', color: 'green', x: .8, y: .1, text: '', target: null, hidden: false },
] } };
beforeEach(() => { node = document.createElement('div'); document.body.append(node); root = createRoot(node); vi.clearAllMocks(); });
afterEach(async () => { await act(async () => root.unmount()); node.remove(); });
async function render(editable = true) { await act(async () => root.render(<MapCanvas file={file} files={[]} scope="/c/world" editing={false} editable={editable} onEdit={edit} onChange={changed} onNavigate={() => {}} />)); }
async function pointer(element: Element, type: string, x: number, y: number) { await act(async () => element.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y }))); }
it('drags only the selected pin using map scale, without opening an inspector mid-drag', async () => {
  await render();
  const pin = node.querySelector<HTMLButtonElement>('[aria-label="Пин: Harbor"]')!;
  pin.setPointerCapture = vi.fn();
  await pointer(pin, 'pointerdown', 100, 100); await pointer(pin, 'pointermove', 200, 150); await pointer(pin, 'pointerup', 200, 150);
  const result = changed.mock.lastCall![0];
  expect(result[0]).toMatchObject({ id: 'harbor', x: .3, y: .45, icon: 'anchor', color: 'blue' });
  expect(result[1]).toEqual(file.content.pins![1]);
  expect(edit).toHaveBeenCalledOnce(); expect(node.querySelector('.campaign-inspector')).toBeNull();
});
it('keeps a second pin inside the image at a different starting position', async () => {
  await render();
  const pin = node.querySelector<HTMLButtonElement>('[aria-label="Пин: Woods"]')!; pin.setPointerCapture = vi.fn();
  await pointer(pin, 'pointerdown', 100, 100); await pointer(pin, 'pointermove', 3100, -2900); await pointer(pin, 'pointerup', 3100, -2900);
  expect(changed.mock.lastCall![0][1]).toMatchObject({ x: 1, y: 0, icon: 'trees' });
});
it('does not treat a click or a cancelled drag as a completed move', async () => {
  await render();
  const pin = node.querySelector<HTMLButtonElement>('[aria-label="Пин: Harbor"]')!; pin.setPointerCapture = vi.fn();
  await pointer(pin, 'pointerdown', 100, 100); await pointer(pin, 'pointermove', 102, 101); await pointer(pin, 'pointerup', 102, 101);
  expect(changed).not.toHaveBeenCalled(); expect(edit).not.toHaveBeenCalled();
  await pointer(pin, 'pointerdown', 100, 100); await pointer(pin, 'pointermove', 200, 150); await pointer(pin, 'pointercancel', 200, 150);
  expect(changed.mock.lastCall![0][0]).toEqual(file.content.pins![0]); expect(edit).not.toHaveBeenCalled();
});
it('allows guests to inspect pins but never move or edit them', async () => {
  await render(false);
  const pin = node.querySelector<HTMLButtonElement>('[aria-label="Пин: Harbor"]')!;
  await pointer(pin, 'pointerdown', 100, 100); await pointer(pin, 'pointermove', 200, 150); await pointer(pin, 'pointerup', 200, 150);
  await act(async () => pin.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 })));
  const menu = document.querySelector('[role=menu]')!;
  expect(menu.textContent).toContain('Показать описание');
  expect(menu.textContent).not.toMatch(/Изменить|Удалить|Добавить/);
  expect(changed).not.toHaveBeenCalled(); expect(edit).not.toHaveBeenCalled();
});
it('only the master can toggle map fog, guests request no original tiles while cells are hidden', async () => {
  const onFog = vi.fn();
  const masked = { ...file, content: { ...file.content, fog: [0] } };
  const show = (owner: boolean) => act(async () => root.render(<MapCanvas file={masked} files={[]} scope="/c/world"
    editing={owner} editable={owner} onEdit={edit} onChange={changed} onNavigate={() => {}} onFog={onFog} />));
  await show(true);
  await act(async () => Array.from(node.querySelectorAll('button')).find(button => button.textContent?.includes('Туман войны'))!.click());
  await act(async () => node.querySelector<HTMLButtonElement>('[aria-label="Участок 1, 1"]')!.click());
  expect(onFog).toHaveBeenCalledWith([]);
  await act(async () => node.querySelector<HTMLButtonElement>('[aria-label="Участок 1, 2"]')!.click());
  expect(onFog).toHaveBeenCalledWith([0, 1]);
  await show(false);
  expect(node.querySelector('.campaign-map-fog, .campaign-map-tile')).toBeNull();
  expect(node.querySelector('.campaign-map-overview')).toBeTruthy();
});
