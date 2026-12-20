// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readHandoutSets } from '../../handouts/sets';
import { apiClient } from '../../api/client';
import { handoutsApi } from '../../handouts/api';
import { filterQuery, libraryFilterPath, readWorkspace, toggleRef, workspaceKey, writeWorkspace } from './workspaceData';
import LibraryWorkspace, { LibraryBookmark } from './LibraryWorkspace';
import WorkspaceEntries from './WorkspaceEntries';

vi.mock('../../api/client', () => ({ apiClient: { get: vi.fn() } }));
vi.mock('../../handouts/api', () => ({ handoutsApi: { save: vi.fn() } }));
vi.mock('../EntityRefRegistry', () => ({ useEntityRef: (_type: string, id: string) => ({ entity: { id, name: id } }) }));
vi.mock('../CanonicalEntityPreview', () => ({ default: () => null }));
vi.mock('../SheetActionLine', () => ({ default: ({ name }: { name: string }) => <button>{name}</button> }));
vi.mock('../../settings', () => ({ useSiteSettings: () => ({ entityDisplay: { actions: 'row', spells: 'row', items: 'row' } }) }));
vi.mock('../../character/passiveCatalog', () => ({ usePassiveCatalog: () => ({ passives: [] }) }));
vi.mock('../../monsters/api', () => ({ monstersApi: { get: vi.fn() } }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('personal library', () => {
  let root: Root, host: HTMLElement;
  beforeEach(() => {
    vi.clearAllMocks(); localStorage.clear();
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
  const click = async (label: string) => {
    const button = [...document.querySelectorAll('button')].find(item => (item.getAttribute('aria-label') || item.textContent) === label);
    expect(button, label).toBeTruthy();
    await act(async () => button!.click());
  };
  const type = async (name: string, value: string) => {
    const input = document.querySelector<HTMLInputElement>(`[aria-label="${name}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  it('uses the canonical query for each library without retaining credentials, selection or unrelated filters', () => {
    const params = new URLSearchParams('q=fire&access_token=no&tag=fire&card=secret&set=set-1&page=2&rarity=rare&spellClass=cleric&narrative=false&format=S');
    const spell = filterQuery('spells', params);
    expect(Object.fromEntries(new URLSearchParams(spell))).toEqual({ type: 'spells', q: 'fire', tag: 'fire', spellClass: 'cleric', narrative: 'false' });
    expect(filterQuery('monsters', params)).toBe('q=fire&tag=fire');
    expect(filterQuery('handouts', params)).toBe('q=fire&format=S');
    expect(libraryFilterPath({ name: 'a', id: 'b', query: params.toString(), kind: 'cards' })).toEqual({
      pathname: '/library', search: 'q=fire&tag=fire&rarity=rare',
    });
  });

  it('prevents stale writes, isolates kinds with matching identifiers and retains unreadable data', () => {
    const original = readWorkspace('user');
    const favorites = toggleRef([{ kind: 'spells', id: 'shared' }], { kind: 'effects', id: 'shared' });
    expect(favorites).toHaveLength(2);
    writeWorkspace('user', original, { ...original, favorites });
    expect(() => writeWorkspace('user', original, original)).toThrow('другой вкладке');
    localStorage.setItem(workspaceKey('user'), 'broken');
    expect(() => writeWorkspace('user', original, original)).toThrow();
    expect(localStorage.getItem(workspaceKey('user'))).toBe('broken');
  });

  it('keeps favorites, mixed collections and saved filters personal across account changes', async () => {
    const render = (userId?: string, kind: 'actions' | 'spells' = 'spells') => act(async () => root.render(<MemoryRouter>
      <LibraryWorkspace userId={userId} kind={kind} params={new URLSearchParams('spellLevel=1&token=secret')}>
        <LibraryBookmark id="one" name="Свет"><button>Открыть запись</button></LibraryBookmark>
      </LibraryWorkspace>
    </MemoryRouter>));
    await render('alice');
    await click('Добавить «Свет» в «Избранное»');
    await click('Новая коллекция'); await type('Название коллекции', 'Маг'); await click('Сохранить');
    await click('Добавить «Свет» в «Маг»');
    await click('Сохранённые фильтры'); await type('Название фильтра', 'Первый круг'); await click('Сохранить');
    expect(document.querySelector('[role=dialog] a')?.getAttribute('href')).toBe('/library?type=spells&spellLevel=1');
    await click('Закрыть');
    await render('alice', 'actions'); await click('Добавить «Свет» в «Маг»');
    const data = readWorkspace('alice');
    expect(data.favorites).toEqual([{ kind: 'spells', id: 'one' }]);
    expect(data.collections[0].entries).toEqual([{ kind: 'spells', id: 'one' }, { kind: 'actions', id: 'one' }]);
    expect(localStorage.getItem(workspaceKey('alice'))).not.toMatch(/secret|Свет/);
    await render('bob');
    expect(host.textContent).not.toContain('Маг');
    expect(host.textContent).toContain('Открыть · 0');
    await render();
    expect(host.querySelector('.library-bookmark')).toBeNull();
    expect(host.textContent).toContain('Открыть запись');
  });

  it('creates only personal handouts from supported records, preserving successful references on a partial failure', async () => {
    vi.mocked(apiClient.get).mockResolvedValueOnce({ data: { id: 'light', name: 'Свет', description: 'Сияет', level: 0 } })
      .mockRejectedValueOnce(new Error('Unavailable'));
    vi.mocked(handoutsApi.save).mockImplementation(async document => ({ document, id: 'receipt', revision: 1, name: document.name, public: false, owner_id: 'dm' }));
    await act(async () => root.render(<MemoryRouter>
      <WorkspaceEntries entries={[{ kind: 'spells', id: 'light' }, { kind: 'actions', id: 'dash' }, { kind: 'cards', id: 'ring' }]}
        userId="dm" collectionName="Встреча" remove={vi.fn()} busy={false} setBusy={vi.fn()}/>
    </MemoryRouter>));
    await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
    await click('Создать личные раздатки · 2');
    expect(handoutsApi.save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ source: { id: 'light', name: 'Свет', kind: 'spells' } }), false);
    expect(readHandoutSets('dm')[0].items).toEqual([{ id: 'receipt', copies: 1 }]);
    expect(host.querySelector('[role=alert]')?.textContent).toContain('проверьте');
    expect(host.querySelectorAll('[aria-label="В комплект раздаток"]:checked')).toHaveLength(1);
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/handouts?set=' + readHandoutSets('dm')[0].id);
  });
});
