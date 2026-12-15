// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HandoutLibrary from './HandoutLibrary';
import HandoutBuilder from './HandoutBuilder';
import { handoutsApi } from './api';
import { newHandout, type HandoutRecord } from './model';
import type { FormattedTextarea } from '../components/FormattedTextarea';

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'owner' } }) }));
vi.mock('./api', () => ({ handoutsApi: { list: vi.fn(), get: vi.fn(), save: vi.fn(), remove: vi.fn() } }));
vi.mock('./HandoutCard', () => ({ default: ({ side }: { side: string }) => <div data-handout-side={side}>Карточка</div>, handoutOverflows: () => false }));
vi.mock('../components/FormattedTextarea', () => ({ FormattedTextarea: ({ id, value, onChange }: ComponentProps<typeof FormattedTextarea>) => <textarea id={id} value={value} onChange={event => onChange(event.target.value)} /> }));
vi.mock('../components/ImageLibraryModal', () => ({ default: () => null }));
vi.mock('../paper-sheet/LibraryPicker', () => ({ LibraryPicker: () => null }));
vi.mock('../components/CanonicalEntityPreview', () => ({ default: () => null }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('handout library and vertical constructor', () => {
  let root: Root, container: HTMLDivElement;
  const small: HandoutRecord = { id:'small', owner_id:'owner', name:'Новая раздатка', revision:1, public:false, document:{...newHandout(),backName:'Калибровка'} };
  const medium: HandoutRecord = { id:'medium', owner_id:'other', name:'Другая запись', revision:1, public:true, document:{...newHandout(),format:'M',backName:'Общий щит'} };
  beforeEach(() => {
    localStorage.clear(); vi.clearAllMocks();
    vi.stubGlobal('ResizeObserver',class { observe() {} disconnect() {} });
    container=document.createElement('div');container.id='root';document.body.append(container);root=createRoot(container);
    vi.mocked(handoutsApi.list).mockImplementation(async params => {
      const rows=[small,medium].filter(row=>!params?.format||row.document.format===params.format);
      return {handouts:rows,total:rows.length,page:1};
    });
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
