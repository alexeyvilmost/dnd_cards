// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PrivateCopy from './PrivateCopy';

const api = vi.hoisted(() => ({get: vi.fn(), put: vi.fn(), delete: vi.fn()}));
vi.mock('../api/client', () => ({apiClient: api}));
(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root, current: string;
const doc = {sets: [{name:'Город'}]};
const stored = {revision: 2, updatedAt: '2026-01-02T10:00:00Z', document: doc};
const read = vi.fn(() => doc);
const restore = vi.fn();
const show = (ownerId = 'a') => act(() => {
  root.render(<PrivateCopy kind="handouts" ownerId={ownerId} scope="self" beforeRestore={() => current} read={read} restore={restore}/>);
});
function click(label: string) {
  const button = [...host.querySelectorAll('button')].find(el => (el.ariaLabel || el.textContent?.trim()) === label);
  expect(button, label).toBeTruthy();
  return act(async () => {button!.click();});
}
beforeEach(() => {
  vi.clearAllMocks(); host = document.createElement('div'); root = createRoot(host);
  current = 'old'; api.get.mockResolvedValue({data:stored}); show();
});
afterEach(() => act(() => root.unmount()));

it('sends nothing before an explicit request and checks the owner and revision', async () => {
  expect(api.get).not.toHaveBeenCalled();
  await click('Копия в аккаунте');
  expect(api.get).toHaveBeenCalledWith('/api/private-copies/handouts/self',expect.objectContaining({headers:{'X-Copy-Owner':'a'}}));
  expect(read).not.toHaveBeenCalled();
  await click('Сохранить в аккаунте');
  expect(api.put).not.toHaveBeenCalled();
  api.put.mockRejectedValueOnce({status:409});
  await click('Заменить');
  expect(api.put).toHaveBeenCalledWith('/api/private-copies/handouts/self',{revision:2,document:doc},expect.anything());
  expect(host.textContent).toContain('другом устройстве');
  expect(restore).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain('Сохранить в аккаунте');
});

it('reloads only the confirmed copy and refuses a concurrent edit on either side', async () => {
  await click('Копия в аккаунте'); await click('Загрузить');
  current='new'; await click('Заменить');
  expect(restore).not.toHaveBeenCalled();
  await click('Загрузить'); api.get.mockResolvedValueOnce({data:{...stored,revision:3}});
  await click('Заменить');
  expect(restore).not.toHaveBeenCalled();
  await click('Загрузить'); api.get.mockResolvedValueOnce({data:{...stored,revision:3}});
  await click('Заменить');
  expect(restore).toHaveBeenCalledExactlyOnceWith(doc);
  show('b');
  expect(host.textContent).not.toContain('Загрузить');
});

it('keeps tombstone revisions and deletes only the selected account copy', async () => {
  await click('Копия в аккаунте');
  await click('Удалить копию из аккаунта'); await click('Отмена');
  expect(api.delete).not.toHaveBeenCalled();
  await click('Удалить копию из аккаунта');
  api.delete.mockResolvedValueOnce({data:{revision:3}}); await click('Удалить копию');
  expect(api.delete).toHaveBeenCalledWith('/api/private-copies/handouts/self',expect.objectContaining({params:{revision:2}}));
  api.put.mockResolvedValueOnce({data:{revision:4,updatedAt:stored.updatedAt}});
  await click('Сохранить в аккаунте');
  expect(api.put).toHaveBeenCalledWith('/api/private-copies/handouts/self',{revision:3,document:doc},expect.anything());
  expect(restore).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Копия сохранена');
});
