// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HandoutLibrary from './HandoutLibrary';
import HandoutBuilder from './HandoutBuilder';
import { handoutsApi } from './api';
import { loadHandoutSet, readHandoutSets, writeHandoutSets } from './sets';
import { newHandout, type HandoutRecord } from './model';
import type { FormattedTextarea } from '../components/FormattedTextarea';

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'owner' } }) }));
vi.mock('./api', () => ({ handoutsApi: { list: vi.fn(), get: vi.fn(), save: vi.fn(), remove: vi.fn() } }));
vi.mock('./HandoutCard', () => ({ default: ({ side }: { side: string }) => <div data-handout-side={side}>Карточка</div>, handoutOverflows: (node: HTMLElement) => node.dataset.overflow === 'true' }));
vi.mock('../utils/exportFonts', () => ({ waitForCardFonts: vi.fn(), waitForCardImages: vi.fn(), getCardCaptureOptions: vi.fn() }));
vi.mock('html-to-image', () => ({ toPng: vi.fn() }));
vi.mock('../components/FormattedTextarea', () => ({ FormattedTextarea: ({ id, value, onChange }: ComponentProps<typeof FormattedTextarea>) => <textarea id={id} value={value} onChange={event => onChange(event.target.value)} /> }));
vi.mock('../components/ImageLibraryModal', () => ({ default: () => null }));
vi.mock('../paper-sheet/LibraryPicker', () => ({ LibraryPicker: () => null }));
vi.mock('../components/CanonicalEntityPreview', () => ({ default: () => null }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('handout library and vertical constructor', () => {
  let root: Root, container: HTMLDivElement;
  const small: HandoutRecord = { id:'small', owner_id:'owner', name:'Новая раздатка', revision:1, public:false, document:{...newHandout(),backName:'Калибровка'} };
  const medium: HandoutRecord = { id:'medium', owner_id:'other', name:'Другая запись', revision:1, public:true, document:{...newHandout(),format:'M',backName:'Общий щит'} };
  const set = { id:'set-1', name:'Для игроков', items:[{id:small.id,copies:3},{id:medium.id,copies:2}] };
  beforeEach(() => {
    localStorage.clear(); vi.clearAllMocks();
    vi.stubGlobal('ResizeObserver',class { observe() {} disconnect() {} });
    container=document.createElement('div');container.id='root';document.body.append(container);root=createRoot(container);
    vi.mocked(handoutsApi.list).mockImplementation(async params => {
      const rows=[small,medium].filter(row=>!params?.format||row.document.format===params.format);
      return {handouts:rows,total:rows.length,page:1};
    });
    vi.mocked(handoutsApi.get).mockImplementation(async id => id === small.id ? small : medium);
  });
  afterEach(async () => { await act(async()=>root.unmount());container.remove();vi.unstubAllGlobals();vi.restoreAllMocks(); });
  const click = async (label: string) => {
    const node=[...document.querySelectorAll<HTMLButtonElement>('button')].find(el=>(el.getAttribute('aria-label')||el.textContent)===label);
    expect(node, label).toBeTruthy();await act(async()=>{node!.focus();node!.click();});
  };
  const change = async (node: HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement,value:string) => {
    await act(async()=>{
      const prototype=node instanceof HTMLSelectElement?HTMLSelectElement.prototype:node instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype,'value')!.set!.call(node,value);
      node.dispatchEvent(new Event(node instanceof HTMLSelectElement?'change':'input',{bubbles:true}));
    });
  };
  it('uses printed names, preserves print selection through filters, and opens owner-aware detail dialogs',async()=>{
    await act(async()=>root.render(<MemoryRouter><HandoutLibrary/></MemoryRouter>));
    expect(container.querySelectorAll('.h-handout-thumbnail')).toHaveLength(2);
    await click('Строки');
    expect(container.querySelectorAll('.sheet-item-row')).toHaveLength(2);
    expect(localStorage.getItem('handouts.library-view')).toBe('list');
    await act(async()=>container.querySelector<HTMLInputElement>('[aria-label="В печать: Калибровка"]')!.click());
    await click('Фильтры');
    const select=container.querySelector<HTMLSelectElement>('.h-library-filters select')!;
    await change(select,'M');
    expect(handoutsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({format:'M',page:1}));
    expect(container.querySelectorAll('.sheet-item-row')).toHaveLength(1);
    expect(container.textContent).toContain('выбрано 1');
    await click('Общий щит');
    const dialog=document.querySelector('[role=dialog]')!;
    expect(dialog.textContent).toContain('Открыть и создать копию');expect(dialog.textContent).not.toContain('Удалить раздатку');
    await act(async()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
    expect(document.querySelector('[role=dialog]')).toBeNull();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Общий щит');
    await change(select,'S');await click('Калибровка');
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('Редактировать');
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('Удалить раздатку');
    vi.spyOn(window,'confirm').mockReturnValue(true);vi.mocked(handoutsApi.remove).mockRejectedValueOnce(new Error('API unavailable'));
    await click('Удалить раздатку');
    expect(handoutsApi.remove).toHaveBeenCalledExactlyOnceWith('small');
    expect(document.querySelector('[role=dialog] [role=alert]')).not.toBeNull();
    expect(container.querySelectorAll('.sheet-item-row')).toHaveLength(1);
    expect(container.querySelector('[title]')).toBeNull();
  });
  it('saves only references per user and protects against overwriting edits in another tab',()=>{
    const stored = writeHandoutSets('owner', [], [{...set,items:[{...small,copies:2}]}]);
    expect(stored).toEqual([{...set,items:[{id:small.id,copies:2}]}]);
    expect(readHandoutSets('owner')).toEqual(stored);
    expect(readHandoutSets('other')).toEqual([]);
    expect(()=>writeHandoutSets('owner', [], [set])).toThrow('другой вкладке');
    expect(()=>writeHandoutSets('owner', stored, [{...set,items:[{id:small.id,copies:51}]}])).toThrow('от 1 до 50');
    expect(()=>writeHandoutSets('owner', stored, [set, {...set,id:'other'}])).toThrow('названием');
    expect(readHandoutSets('owner')).toEqual(stored);
  });
  it('keeps the existing selection on a transient API failure and excludes inaccessible references',async()=>{
    vi.mocked(handoutsApi.get).mockRejectedValueOnce({response:{status:503}});
    await expect(loadHandoutSet(set, 'owner', new AbortController().signal)).rejects.toThrow('соединение');
    vi.mocked(handoutsApi.get).mockRejectedValueOnce({response:{status:404}});
    await expect(loadHandoutSet(set, 'owner', new AbortController().signal)).resolves.toEqual({rows:[medium],copies:{medium:2},missing:1});
    await expect(loadHandoutSet(set, 'other', new AbortController().signal)).resolves.toEqual({rows:[medium],copies:{medium:2},missing:1});
  });
  it('persists quantities across print navigation and edits, reloads via a session link, and deletes only the set',async()=>{
    const render = async (url: string) => act(async()=>root.render(<MemoryRouter key={url} initialEntries={[url]}><HandoutLibrary/></MemoryRouter>));
    await render('/handouts');
    await click('Выбрать страницу'); await click('Печать выбранных · 2');
    const count = () => container.querySelector<HTMLInputElement>('[aria-label="Копий: Калибровка"]')!;
    await change(count(),'4');
    await click('← Вернуться к выбору'); await click('Печать выбранных · 2');
    expect(count().value).toBe('4');
    await click('Сохранить комплект');
    await change(container.querySelector<HTMLInputElement>('[aria-label="Название комплекта"]')!,set.name);
    await click('Сохранить');
    const stored=readHandoutSets('owner')[0];
    expect(stored.items).toEqual([{id:small.id,copies:4},{id:medium.id,copies:1}]);
    await render('/handouts?set='+stored.id);
    expect(handoutsApi.get).toHaveBeenCalledTimes(2);
    expect(count().value).toBe('4');
    await click('Исключить из печати: Общий щит');
    await change(count(),'2'); await click('Сохранить изменения'); await click('Сохранить');
    expect(readHandoutSets('owner')).toEqual([{...stored,items:[{id:small.id,copies:2}]}]);
    vi.spyOn(window,'confirm').mockReturnValue(true);
    await click('Удалить комплект');
    expect(readHandoutSets('owner')).toEqual([]);
    expect(handoutsApi.remove).not.toHaveBeenCalled();
    expect(count().value).toBe('2');
  });
  it('offers presentation without editing controls and resets the side on navigation',async()=>{
    await act(async()=>root.render(<MemoryRouter><HandoutLibrary/></MemoryRouter>));
    await click('Выбрать страницу'); await click('Показать игрокам');
    const dialog = document.querySelector('[role=dialog]')!;
    expect(dialog.querySelectorAll('[data-handout-side]')).toHaveLength(1);
    expect(dialog.querySelector('[data-handout-side=back]')).not.toBeNull();
    await click('Перевернуть');
    expect(dialog.querySelector('[data-handout-side=front]')).not.toBeNull();
    await click('Следующая раздатка');
    expect(dialog.querySelector('[data-handout-side=back]')).not.toBeNull();
    await act(async()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true})));
    expect(dialog.querySelector('[role=status]')?.textContent).toBe('1 / 2');
    expect(dialog.textContent).not.toContain('Редактировать');
    await click('Завершить показ');
    await click('Просмотр: Калибровка');
    expect(document.querySelector('[role=dialog]')?.textContent).not.toContain('Ссылка для игроков');
    await click('Закрыть просмотр раздатки'); await click('Просмотр: Общий щит');
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('Ссылка для игроков');
  });
  it('never opens a private handout through a player link, even when signed in as the owner',async()=>{
    await act(async()=>root.render(<MemoryRouter initialEntries={['/handouts?show=small']}><HandoutLibrary/></MemoryRouter>));
    expect(document.querySelector('[role=dialog]')).toBeNull();
    expect(container.querySelector('[role=alert]')?.textContent).toContain('доступ');
    await act(async()=>root.render(<MemoryRouter key="public" initialEntries={['/handouts?show=medium']}><HandoutLibrary/></MemoryRouter>));
    expect(document.querySelector('[role=dialog] [data-handout-side=back]')).not.toBeNull();
    expect(handoutsApi.list).not.toHaveBeenCalled();
  });
  it('warns about unavailable cards and asks before removing missing references from a set',async()=>{
    writeHandoutSets('owner', [], [set]);
    vi.mocked(handoutsApi.get).mockRejectedValueOnce({response:{status:404}});
    await act(async()=>root.render(<MemoryRouter initialEntries={['/handouts?set=set-1']}><HandoutLibrary/></MemoryRouter>));
    expect(container.querySelector('[role=alert]')?.textContent).toContain('Недоступно раздаток — 1');
    expect(container.querySelectorAll('.h-print-row')).toHaveLength(1);
    const confirm=vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await click('Сохранить изменения'); await click('Сохранить');
    expect(readHandoutSets('owner')).toEqual([set]);
    await click('Сохранить');
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(readHandoutSets('owner')[0].items).toEqual([{id:medium.id,copies:2}]);
    expect(container.querySelector('[role=alert]')).toBeNull();
  });
  it('allows loading a failed set again without losing the selection',async()=>{
    writeHandoutSets('owner', [], [set]);
    vi.mocked(handoutsApi.get).mockRejectedValueOnce({response:{status:503}});
    await act(async()=>root.render(<MemoryRouter><HandoutLibrary/></MemoryRouter>));
    await act(async()=>container.querySelector<HTMLInputElement>('[aria-label="В печать: Калибровка"]')!.click());
    vi.spyOn(window,'confirm').mockReturnValue(true);
    await change(container.querySelector<HTMLSelectElement>('[aria-label="Комплект"]')!,set.id);
    expect(container.querySelector<HTMLInputElement>('[aria-label="В печать: Калибровка"]')!.checked).toBe(true);
    await click('Повторить загрузку');
    expect(container.querySelectorAll('.h-print-row')).toHaveLength(2);
  });
  it('checks all faces before capture, reports every broken card, and drops stale checks after edits',async()=>{
    const { toPng } = await import('html-to-image');
    await act(async()=>root.render(<MemoryRouter><HandoutLibrary/></MemoryRouter>));
    await click('Выбрать страницу'); await click('Печать выбранных · 2');
    await click('Проверить перед печатью');
    expect(container.textContent).toContain('Проверено сторон — 4');
    await change(container.querySelector<HTMLInputElement>('[aria-label="Копий: Калибровка"]')!,'4');
    expect(container.textContent).not.toContain('Проверено сторон');
    container.querySelector<HTMLElement>('[data-capture="small:front"]')!.dataset.overflow='true';
    container.querySelector<HTMLElement>('[data-capture="medium:back"]')!.append(document.createElement('img'));
    await click('Скачать PDF для печати');
    expect(container.querySelector('[role=alert]')?.textContent).toContain('«Калибровка» · лицо');
    expect(container.querySelector('[role=alert]')?.textContent).toContain('«Общий щит» · оборот');
    expect(toPng).not.toHaveBeenCalled();
  });
  it('keeps edited fields when navigating between vertical sections and exposes print export',async()=>{
    await act(async()=>root.render(<MemoryRouter initialEntries={['/handouts/new']}><Routes><Route path="/handouts/new" element={<HandoutBuilder/>}/></Routes></MemoryRouter>));
    const name=container.querySelector<HTMLInputElement>('.h-editor input[maxlength="300"]')!;
    await change(name,'Мой набор');await click('Лицевая сторона');
    const body=container.querySelectorAll<HTMLTextAreaElement>('textarea')[2];
    await change(body,'**Моё правило**');await click('Рубашка');await click('Лицевая сторона');
    expect(container.querySelectorAll<HTMLTextAreaElement>('textarea')[2].value).toBe('**Моё правило**');
    await click('Основное');expect(container.querySelector<HTMLInputElement>('.h-editor input[maxlength="300"]')!.value).toBe('Мой набор');
    await click('Оформление');expect(container.textContent).toContain('Верхняя подпись рубашки, пт');
    await click('Печать и экспорт');expect(container.textContent).toContain('Сетка 4×4 малых');
    expect(container.querySelector('nav[aria-label="Разделы конструктора раздатки"] [aria-current="page"]')?.getAttribute('aria-label')).toBe('Печать и экспорт');
    expect(handoutsApi.save).not.toHaveBeenCalled();
  });
});
