// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../api/client';
import { encountersApi, isEncounterCreationId } from '../battle/encountersApi';
import { sha256String } from '../rules-core/determinism';
import EncounterList from './EncounterList';

const auth = vi.hoisted(() => ({ user: { id: 'owner' }, token: 'test-session' }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const room = { id: 'new', name: 'Переправа', owner_user_id: 'owner', seq: 0, state: { combatants: [], round: 1, activeIndex: 0 } };

describe('EncounterList', () => {
  let container: HTMLDivElement, root: Root;
  const field = () => container.querySelector('input')!;
  const create = () => container.querySelector<HTMLButtonElement>('.site-button-primary')!;
  const retry = () => act(async () => container.querySelector<HTMLButtonElement>('button:not(.site-button-primary)')!.click());
  const render = () => act(async () => {
    root.render(<MemoryRouter><Routes>
      <Route path="/" element={<EncounterList />} />
      <Route path="/encounter/new" element={<p>Доска боя</p>} />
    </Routes></MemoryRouter>);
  });
  const nameRoom = (title = room.name) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field(), title);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
  beforeEach(() => {
    auth.user.id = crypto.randomUUID();
    localStorage.setItem('auth_token', auth.token);
    container = document.createElement('div');
    root = createRoot(container);
    vi.spyOn(encountersApi, 'list').mockResolvedValue([]);
    vi.spyOn(encountersApi, 'create').mockResolvedValue(room);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    sessionStorage.clear();
    localStorage.clear();
  });

  it('distinguishes a read failure from an empty list and retries only GET', async () => {
    vi.mocked(encountersApi.list).mockRejectedValueOnce(new ApiRequestError('Internal error', 500, undefined, undefined, 'read-01'));
    await render();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('read-01');
    expect(container.textContent).not.toContain('Боёв пока нет');
    expect(create().disabled).toBe(true);
    await retry();
    expect(container.textContent).toContain('Боёв пока нет');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(encountersApi.create).not.toHaveBeenCalled();
  });

  it('preserves the title on a rejected POST and permits a deliberate second attempt', async () => {
    vi.mocked(encountersApi.create).mockRejectedValueOnce(new ApiRequestError('Нет прав', 403, undefined, undefined, 'post-02'));
    await render();
    await nameRoom();
    await act(async () => { create().click(); create().click(); });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Нет прав');
    expect(container.textContent).toContain('post-02');
    expect(field().value).toBe(room.name);
    expect(encountersApi.create).toHaveBeenCalledExactlyOnceWith(room.name, expect.any(String));
    expect(sessionStorage.length).toBe(0);
    await act(async () => create().click());
    expect(container.textContent).toBe('Доска боя');
  });

  it('reuses the same UUID only on explicit retry and never guesses the result from matching names', async () => {
    const old = { ...room, id: 'old' };
    vi.mocked(encountersApi.list).mockResolvedValueOnce([old]).mockRejectedValueOnce(
      new ApiRequestError('Сбой', 502, undefined, undefined, 'read-03'),
    ).mockResolvedValueOnce([old, room]);
    vi.mocked(encountersApi.create).mockRejectedValueOnce(new ApiRequestError('Timeout', undefined, undefined, undefined, 'post-03'));
    await render();
    await nameRoom();
    await act(async () => create().click());
    expect(container.textContent).toContain('post-03');
    expect(container.textContent).toContain('read-03');
    expect(create().disabled).toBe(true);
    await retry();
    expect(field().value).toBe(room.name);
    expect(container.querySelector('p a')).toBeNull();
    expect(create().textContent).toBe('Повторить запрос');
    const id = vi.mocked(encountersApi.create).mock.calls[0][1];
    expect(isEncounterCreationId(id)).toBe(true);
    expect(encountersApi.create).toHaveBeenCalledTimes(1);
    expect(Object.values(sessionStorage)).toEqual([id]);
    for (const text of [room.name, auth.user.id, auth.token]) expect(JSON.stringify(sessionStorage)).not.toContain(text);
    await act(async () => create().click());
    expect(encountersApi.create).toHaveBeenLastCalledWith(room.name, id);
    expect(container.textContent).toBe('Доска боя');
    expect(sessionStorage.length).toBe(0);
  });

  it('recovers a previous tab request after reentering its title and isolates it across accounts', async () => {
    const owner = auth.user.id;
    const previousId = crypto.randomUUID();
    const storageKey = `encounter:create:${sha256String(owner)}:${sha256String(JSON.stringify([owner, room.name]))}`;
    sessionStorage.setItem(storageKey, previousId);
    await render();
    expect(container.textContent).toContain('введите прежнее название');
    expect(field().value).toBe('');
    await nameRoom('Другое название');
    expect(create().textContent).toBe('Создать бой');
    await nameRoom();
    expect(create().textContent).toBe('Повторить запрос');
    auth.user.id = 'another-owner';
    await render();
    await nameRoom();
    expect(create().textContent).toBe('Создать бой');
    auth.user.id = owner;
    await render();
    await nameRoom(`  ${room.name}  `);
    expect(encountersApi.create).not.toHaveBeenCalled();
    await act(async () => create().click());
    expect(encountersApi.create).toHaveBeenCalledExactlyOnceWith(room.name, previousId);
    expect(sessionStorage.length).toBe(0);
  });

  it('keeps an in-memory retry ID when storage and secure-context APIs are unavailable', async () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    vi.stubGlobal('sessionStorage', undefined);
    vi.mocked(encountersApi.create).mockRejectedValueOnce(new Error('timeout'));
    await render();
    await nameRoom();
    await act(async () => create().click());
    const id = vi.mocked(encountersApi.create).mock.calls[0][1];
    expect(isEncounterCreationId(id)).toBe(true);
    await act(async () => root.render(null));
    await render();
    await nameRoom();
    await act(async () => create().click());
    expect(encountersApi.create).toHaveBeenLastCalledWith(room.name, id);
  });

  it('persists the UUID before sending and ignores a late acknowledgement after switching accounts', async () => {
    let respond!: (value: typeof room) => void;
    vi.mocked(encountersApi.create).mockImplementationOnce(() => new Promise((resolve) => { respond = resolve; }));
    await render();
    await nameRoom();
    await act(async () => create().click());
    const id = vi.mocked(encountersApi.create).mock.calls[0][1];
    expect(Object.values(sessionStorage)).toEqual([id]);
    auth.user.id = 'second-owner';
    await render();
    await act(async () => respond(room));
    expect(container.textContent).not.toContain('Доска боя');
    expect(field().value).toBe('');
    await nameRoom();
    await act(async () => create().click());
    expect(vi.mocked(encountersApi.create).mock.calls[1][1]).not.toBe(id);
    expect(Object.values(sessionStorage)).toEqual([id]);
  });

  it.each([
    [409, 'encounter_creation_conflict', 'другому бою'],
    [410, 'encounter_deleted', 'уже удалён'],
  ] as const)('handles terminal reply %s without replaying automatically', async (status, code, message) => {
    vi.mocked(encountersApi.create).mockRejectedValueOnce(new Error('timeout'))
      .mockRejectedValueOnce(new ApiRequestError('Сбой', status, code, undefined, 'req-terminal'));
    await render();
    await nameRoom();
    await act(async () => create().click());
    await act(async () => create().click());
    const calls = vi.mocked(encountersApi.create).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(calls[1]);
    expect(container.textContent).toContain(message);
    expect(container.textContent).toContain('req-terminal');
    expect(create().textContent).toBe('Создать бой');
    expect(sessionStorage.length).toBe(0);
    await act(async () => create().click());
    expect(calls[2][1]).not.toBe(calls[0][1]);
  });
});
