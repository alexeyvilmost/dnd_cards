// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import CatalogVersions from './CatalogVersions';

const api = vi.hoisted(() => ({get: vi.fn(), post: vi.fn(), bust: vi.fn()}));
vi.mock('../api/client', () => ({apiClient:api}));
vi.mock('../api/apiCache', () => ({bustPrefix:api.bust}));
vi.mock('./EntityReferences', () => ({ReferenceImpact: () => <div>Связи механик</div>}));

(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const path='/api/catalog-versions/spell/id';
const close = vi.fn(), restored = vi.fn();
const show = () => act(async () => root.render(<CatalogVersions type="spell" id="id" name="Стрела" labels={{name:'Название',description:'Описание'}} onClose={close} onRestored={restored}/>));
const find = (label: string) => [...host.querySelectorAll('button')].find(el => el.textContent?.trim() === label);
const click = (label: string) => act(async () => find(label)!.click());
const row = (n: number) => ({
  version_id: String(100+n), revision:n, created_at:'2026-10-04T10:11:12Z',
  changed_fields:['description','mechanics'], editor:'self', kind:n===1?'baseline':'migration',
});
const page = {head:'103',versions:[row(3),row(2)],has_more:true};
const snapshot = (id: string) => ({name:'Стрела', description:'Текст '+id, mechanics:{level: Number(id)-100}});
beforeEach(() => {
  vi.resetAllMocks();
  host=document.createElement('div'); document.body.append(host); root=createRoot(host);
  api.get.mockImplementation(async (url: string) => ({data:url===path?page:
    url.includes('?before=2')?{...page,versions:[row(1)],has_more:false}:
      {head:page.head,snapshot:snapshot(url.split('/').at(-1)!)}}));
});
afterEach(async () => {await act(async () => root.unmount());host.remove();});

it('compares by field, pages back, and sends only a protected restore command after confirmation',async () => {
  await show();
  expect(host.querySelectorAll('article')).toHaveLength(2);
  expect(host.textContent).toContain('Обновление каталога');
  expect(host.querySelectorAll('mark')).toHaveLength(4);
  expect(host.querySelector('.cv-delta code')?.textContent).toBe('level');
  expect(host.textContent).not.toContain('Название');
  await act(async () => host.querySelector('input')!.click());
  expect(host.textContent).toContain('Название');
  await click('Показать более ранние');
  expect(api.get).toHaveBeenCalledWith(path+'?before=2');
  await act(async () => host.querySelectorAll<HTMLButtonElement>('nav button')[2].click());
  expect(host.textContent).toContain('Текст 101');
  const select=host.querySelector('select')!;
  await act(async () => {select.value='102';select.dispatchEvent(new Event('change',{bubbles:true}));});
  expect(host.textContent).toContain('Текст 102');
  expect(find('Восстановить версию 1')).toBeUndefined();
  await click('Сравнить с текущей');
  await click('Восстановить версию 1');
  expect(host.textContent).toContain('Связи механик');
  expect(api.post).not.toHaveBeenCalled();
  await act(async () => {document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));});
  expect(close).not.toHaveBeenCalled();
  await click('Восстановить версию 1');
  api.post.mockResolvedValue({data:{revision:4}});
  await act(async () => {const button=find('Подтвердить восстановление')!; button.click(); button.click();});
  expect(api.post).toHaveBeenCalledOnce();
  expect(api.post).toHaveBeenCalledWith(path+'/101/restore',{expected_head:'103'});
  expect(restored).toHaveBeenCalledWith(4);
  expect(api.bust).toHaveBeenCalledWith('/api/');
});
it('handles untouched records and disables stale comparisons and rejected restores',async () => {
  api.get.mockRejectedValueOnce(new Error('Недоступно'));
  await show();
  expect(host.textContent).toContain('Недоступно');
  await click('Обновить историю');
  await click('Восстановить версию 2');
  api.post.mockRejectedValueOnce(new Error('Запись изменилась'));
  await click('Подтвердить восстановление');
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Запись изменилась');
  expect(restored).not.toHaveBeenCalled();
  expect(api.bust).not.toHaveBeenCalled();
  api.get.mockResolvedValueOnce({data:page}).mockResolvedValueOnce({data:{head:'104',snapshot:{}}});
  await click('Обновить историю');
  expect(host.textContent).toContain('Запись изменилась');
  api.get.mockResolvedValueOnce({data:{head:'0',versions:[],has_more:false}});
  await click('Обновить историю');
  expect(host.textContent).toContain('Изменений пока нет');
  expect(host.querySelector('nav')).toBeNull();
});
