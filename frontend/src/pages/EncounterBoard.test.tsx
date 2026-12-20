// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../api/client';
import { charactersV3Api } from '../character/api';
import type { ForgeCharacter } from '../character/types';
import { EncounterStreamError, encountersApi, type EncounterApplyResult } from '../battle/encountersApi';
import type { Encounter } from '../battle/encounterTypes';
import EncounterBoard from './EncounterBoard';

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'owner' } }) }));
vi.mock('../components/ActiveEffectCard', () => ({ default: () => null }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const initial: Encounter = {
  id: 'room', owner_user_id: 'owner', name: 'Тестовый бой', seq: 3,
  state: { combatants: [{ actorId: 'target', hp: 10, maxHp: 10, name: 'Цель' }], round: 1, activeIndex: 0 },
};

describe('EncounterBoard', () => {
  let container: HTMLDivElement, root: Root;
  const alert = () => container.querySelector('[role="alert"]')?.textContent;
  const button = (text: string) => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text))!;
  const click = (text: string) => act(async () => button(text).click());
  const input = (label: string) => container.querySelector<HTMLInputElement>(`input[placeholder="${label}"],input[aria-label="${label}"]`)!;
  const enter = (label: string, value: string) => {
    const field = input(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const render = () => act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/encounter/room']}>
        <Routes><Route path="/encounter/:id" element={<EncounterBoard />} /></Routes>
      </MemoryRouter>,
    );
  });

  beforeEach(() => {
    container = document.createElement('div');
    root = createRoot(container);
    vi.spyOn(encountersApi, 'get').mockResolvedValue(initial);
    vi.spyOn(encountersApi, 'getEvents').mockResolvedValue([]);
    vi.spyOn(encountersApi, 'apply').mockRejectedValue(new Error('Unexpected command'));
    vi.spyOn(encountersApi, 'stream').mockImplementation(async (_id, _seq, options) => {
      options.onOpen?.();
      await new Promise<void>((end) => options.signal.addEventListener('abort', () => end(), { once: true }));
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
  });

  it('keeps entered data across a conflict, reconciles once and waits for explicit resubmission', async () => {
    await render();
    await act(async () => {
      enter('Имя существа', 'Бобёр');
      enter('HP', '14');
      enter('КД', '11');
    });
    const conflict = new ApiRequestError('Устарело', 409, 'encounter_revision_conflict', undefined, 'req-conflict');
    vi.mocked(encountersApi.apply).mockRejectedValueOnce(conflict);
    vi.mocked(encountersApi.get).mockResolvedValueOnce({ ...initial, seq: 4, state: { ...initial.state, round: 2 } });
    await click('+ Существо');
    expect(alert()).toContain('Состояние боя изменилось');
    expect(alert()).toContain('req-conflict');
    expect(encountersApi.get).toHaveBeenCalledTimes(2);
    expect(encountersApi.apply).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Раунд 2');
    expect(input('Имя существа').value).toBe('Бобёр');
    expect(input('HP').value).toBe('14');
    expect(input('КД').value).toBe('11');

    let acknowledge!: (value: EncounterApplyResult) => void;
    vi.mocked(encountersApi.apply).mockReturnValueOnce(new Promise((resolve) => { acknowledge = resolve; }));
    await act(async () => { button('+ Существо').click(); button('+ Существо').click(); });
    expect(button('+ Существо').disabled).toBe(true);
    expect(input('Имя существа').value).toBe('Бобёр');
    expect(encountersApi.apply).toHaveBeenCalledTimes(2);
    expect(encountersApi.apply).toHaveBeenLastCalledWith('room', 4, expect.objectContaining({
      add: [expect.objectContaining({ name: 'Бобёр', hp: 14, ac: 11 })],
    }));
    await act(async () => acknowledge({ seq: 5, state: initial.state }));
    expect(input('Имя существа').value).toBe('');
    expect(input('HP').value).toBe('');
    expect(input('КД').value).toBe('');
    expect(alert()).toBeUndefined();
  });

  it('distinguishes a failed character list from an empty list and keeps ordinary 409 messages', async () => {
    vi.spyOn(charactersV3Api, 'list')
      .mockRejectedValueOnce(new ApiRequestError('Список недоступен', 503, undefined, undefined, 'req-list'))
      .mockResolvedValueOnce([
        { id: 'char', name: 'Друид', access_mode: 'owner', current_hp: 8, max_hp: 8, armor_class: 14 } as ForgeCharacter,
        { id: 'rogue', name: 'Следопыт', access_mode: 'owner', character_type: 'dungeon_crawl' } as ForgeCharacter,
        { id: 'foreign', name: 'Паладин', access_mode: 'legacy_public_readonly' } as ForgeCharacter,
      ]);
    await render();
    await click('+ Персонаж');
    expect(alert()?.match(/req-list/g)).toHaveLength(1);
    expect(container.textContent).not.toContain('Персонажей нет');
    await click('Повторить загрузку');
    expect(container.textContent).not.toMatch(/Следопыт|Паладин/);
    vi.mocked(encountersApi.apply).mockRejectedValueOnce(new ApiRequestError('Персонаж уже участвует в другом бою', 409, undefined, undefined, 'req-409'));
    await click('Друид');
    expect(alert()).toContain('уже участвует в другом бою');
    expect(alert()).toContain('req-409');
    expect(encountersApi.get).toHaveBeenCalledTimes(1);
    expect(button('Друид')).toBeDefined();
  });

  it('shows the request number on a failed damage command and blocks stale changes until a successful GET', async () => {
    await render();
    await act(async () => enter('кол-во', '4'));
    vi.mocked(encountersApi.apply).mockRejectedValueOnce(new ApiRequestError('Сбой', 500, undefined, undefined, 'req-post'));
    vi.mocked(encountersApi.get).mockRejectedValueOnce(new ApiRequestError('Сбой', 503, undefined, undefined, 'req-get'));
    await click('Урон');
    const alerts = Array.from(container.querySelectorAll('[role="alert"]'), (el) => el.textContent);
    expect(alerts).toEqual(expect.arrayContaining([expect.stringContaining('req-get'), expect.stringContaining('req-post')]));
    expect(container.textContent).toContain('10/10');
    expect(input('кол-во').value).toBe('4');
    expect(button('Урон').disabled).toBe(true);
    await click('Повторить загрузку');
    expect(button('Урон').disabled).toBe(false);
    expect(encountersApi.apply).toHaveBeenCalledTimes(1);
    expect(encountersApi.get).toHaveBeenCalledTimes(3);
  });

  it('can retry initial and journal reads independently without posting commands', async () => {
    vi.mocked(encountersApi.get).mockRejectedValueOnce(new ApiRequestError('Сбой', 500, undefined, undefined, 'req-room'));
    vi.mocked(encountersApi.getEvents).mockRejectedValueOnce(new ApiRequestError('Сбой', 500, undefined, undefined, 'req-history'));
    await render();
    expect(alert()).toContain('req-room');
    await click('Повторить загрузку');
    expect(alert()).toContain('req-history');
    expect(container.textContent).toContain('10/10');
    expect(button('Урон').disabled).toBe(false);
    await click('Повторить загрузку');
    expect(alert()).toBeUndefined();
    expect(encountersApi.getEvents).toHaveBeenCalledTimes(2);
    expect(encountersApi.stream).toHaveBeenCalledTimes(1);
    expect(encountersApi.apply).not.toHaveBeenCalled();
  });

  it('shows a stream rejection and its request number without retrying forbidden access', async () => {
    vi.mocked(encountersApi.stream).mockRejectedValueOnce(new EncounterStreamError('Нет доступа к этому бою', 403, 'req-stream'));
    await render();
    expect(alert()).toContain('Нет доступа к этому бою');
    expect(alert()).toContain('req-stream');
    expect(button('Следующий ход')).toBeUndefined();
    expect(container.textContent).not.toContain('Цель');
    expect(encountersApi.stream).toHaveBeenCalledTimes(1);
  });

  it('lets the master delegate a creature and confirms revocation separately', async () => {
    const room = { ...initial, member_user_ids: ['owner', 'player'] };
    vi.mocked(encountersApi.get).mockResolvedValue(room);
    vi.mocked(encountersApi.apply).mockResolvedValue({ ...room, seq: 4 });
    await render();
    const select = container.querySelector<HTMLSelectElement>('select[aria-label^="Управление"]')!;
    expect(Array.from(select.options, o => o.value)).toEqual(['', 'player']);
    await act(async () => { select.value = 'player'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(encountersApi.apply).toHaveBeenLastCalledWith('room', 3, expect.objectContaining({
      command_id: expect.any(String), assign_creature: { actor_id: 'target', controller_user_id: 'player' },
    }));
    await click('Отозвать доступ');
    expect(container.textContent).toContain('Листы сохранятся');
    expect(encountersApi.apply).toHaveBeenCalledTimes(1);
    await click('Подтвердить отзыв доступа');
    expect(encountersApi.apply).toHaveBeenLastCalledWith('room', 4, expect.objectContaining({
      command_id: expect.any(String), revoke_user_id: 'player',
    }));
  });
});
