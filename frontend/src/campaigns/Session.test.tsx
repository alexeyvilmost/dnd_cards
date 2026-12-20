// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { charactersV3Api } from '../character/api';
import { encountersApi } from '../battle/encountersApi';
import { readHandoutSets } from '../handouts/sets';
import { campaignsApi } from './api';
import Session, { SessionIndex } from './Session';
import Treasury from './Treasury';
import { acknowledgeSave, readDraft, writeDraft } from './drafts';
import type { CampaignFile, FileSummary } from './types';

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'alice' } }) }));
vi.mock('../components/EntityReferences', () => ({ ReferenceItem: ({ reference }: { reference: { entity_id: string } }) => <span>{reference.entity_id}</span> }));
vi.mock('../api/client', () => ({ cardsApi: { getCards: vi.fn(async () => ({ cards: [{ id: 'dagger' }] })) } }));
vi.mock('../character/api', () => ({ charactersV3Api: { listPreviews: vi.fn(async () => [{ id: 'hero', name: 'Эрин', level: 8 }]) } }));
vi.mock('../battle/encountersApi', () => ({ encountersApi: {
  list: vi.fn(async () => [{ id: 'room', name: 'Побег', owner_user_id: 'alice' }]),
  get: vi.fn(async () => ({ id: 'room', owner_user_id: 'alice', seq: 3, state: {combatants: []} })),
  apply: vi.fn(),
} }));
vi.mock('../handouts/sets', () => ({ readHandoutSets: vi.fn(() => [{ id: 'set', name: 'Письма' }]) }));
vi.mock('./api', () => ({ CampaignError: class extends Error {}, campaignsApi: { media: () => '/media', roll: vi.fn(), sessionRolls: vi.fn(async () => [
  { id: 'hidden', author: 'gm', shared: false, formula: '5d12', total: 25, created_at: '' },
  { id: 'visible', author: 'player', shared: true, formula: '1d20', total: 18, created_at: '' },
]) } }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let node: HTMLDivElement, root: Root;
const file: CampaignFile = {
  id: 'session', campaign_id: 'world', parent_id: null, kind: 'session', name: 'Встреча', hidden: false, revision: 1, updated_at: '',
  content: {
    markdown: 'Добро пожаловать!\n:::secret\nЗасада\n:::', notes: 'Сокровища', branches: 'Альтернатива',
    characters: ['hero'], encounters: ['room'], handout_set: 'set',
    links: [{ id: 'town', role: 'places', shared: true }, { id: 'plot', role: 'people', shared: false },
      { id: 'hidden', role: 'loot', shared: true }],
  },
};
const files: FileSummary[] = [
  { ...file, kind: 'page', id: 'town', name: 'Таверна' },
  { ...file, kind: 'page', id: 'plot', name: 'Шпион' },
  { ...file, kind: 'page', id: 'hidden', name: 'Амулет', hidden: true },
];
const change = vi.fn();
beforeEach(() => {
  node = document.createElement('div'); document.body.append(node); root = createRoot(node);
  vi.clearAllMocks(); sessionStorage.clear(); localStorage.clear();
});
afterEach(async () => { await act(async () => root.unmount()); node.remove(); });
async function render(guest = false, editing = false) {
  await act(async () => root.render(<Session file={file} files={files} scope={guest ? '/public/link' : '/c/world'}
    guest={guest} editing={editing} hidden={item => item.hidden} onNavigate={vi.fn()} onShare={vi.fn()} onChange={change} dirty={false} />));
}
it('links the master to current character sheets, encounters and their own handout set', async () => {
  await render();
  expect(readHandoutSets).toHaveBeenCalledWith('alice');
  for (const [url, title] of [['/characters-v3/hero', 'Эрин'], ['/encounter/room', 'Побег'], ['/handouts?set=set', 'Письма']]) {
    expect(node.querySelector(`a[href="${url}"]`)?.textContent).toContain(title);
  }
  expect(node.textContent).toContain('5d12');
  expect(node.querySelector<HTMLInputElement>('[type=checkbox]')?.checked).toBe(false);
  await render(false, true);
  await act(async () => node.querySelector<HTMLButtonElement>('[aria-label="Показать игрокам · Шпион"]')!.click());
  expect(change.mock.calls[0][0].content).toEqual({ ...file.content, phase: 'planned', date: '', links: file.content.links!.map(link => ({ ...link, shared: true })) });
});
async function clickAction(label: string) {
  const button = Array.from(node.querySelectorAll('button')).find(b => b.textContent === label);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

it('confirms enrollment over LAN HTTP and replays exactly the same request after disconnect', async () => {
  vi.stubGlobal('crypto', {getRandomValues: crypto.getRandomValues.bind(crypto)});
  try {
    await render();
    vi.mocked(charactersV3Api.listPreviews).mockResolvedValueOnce([{id:'hero', name:'Эрин', access_mode:'owner'}] as never);
    vi.mocked(encountersApi.apply).mockRejectedValueOnce(Error('connection interrupted'))
      .mockResolvedValueOnce({seq:4, committed_seq:4, state:{combatants:[{characterId:'hero'}]}} as never);
    await clickAction('Подготовить группу');
    expect(node.textContent).toContain('Добавить в бой');
    expect(encountersApi.apply).not.toHaveBeenCalled();
    await clickAction('Добавить группу');
    await clickAction('Проверить результат');
    const calls = vi.mocked(encountersApi.apply).mock.calls;
    expect(calls[0]).toEqual(calls[1]);
    const uuid = expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    expect(calls[0]).toEqual(['room',3,expect.objectContaining({command_id:uuid,
      add:[{actorId:uuid, characterId:'hero'}]})]);
    expect(node.textContent).toContain('Группа на доске');
  } finally { vi.unstubAllGlobals(); }
});
it('blocks incomplete parties and refreshes the enrollment plan after conflicts',async()=>{
  await render();
  await clickAction('Подготовить группу');
  expect(node.textContent).toContain('недоступный лист');
  vi.mocked(charactersV3Api.listPreviews).mockResolvedValueOnce([{id:'hero', name:'Эрин', access_mode:'owner'}] as never);
  await clickAction('Подготовить группу');
  vi.mocked(encountersApi.apply).mockRejectedValueOnce({status:409});
  await clickAction('Добавить группу');
  expect(node.textContent).toContain('Состояние боя изменилось');
  vi.mocked(encountersApi.get).mockResolvedValueOnce({id:'room',owner_user_id:'alice',seq:4,state:{combatants:[{characterId:'hero'}]}} as never);
  await clickAction('Подготовить группу');
  expect(node.textContent).toContain('Группа на доске');
  expect(encountersApi.apply).toHaveBeenCalledTimes(1);
});
it('shows only player content even when the owner account is logged into the same browser', async () => {
  await render(true, true);
  for (const value of ['Добро пожаловать', 'Таверна', '1d20']) expect(node.textContent).toContain(value);
  for (const value of ['Сокровища', 'Альтернатива', 'Засада', 'Эрин', 'Побег', 'Письма', 'Амулет', 'Шпион', '5d12']) {
    expect(node.textContent).not.toContain(value);
  }
  expect(node.querySelector('textarea,select,a')).toBeNull();
  expect(readHandoutSets).not.toHaveBeenCalled();
  expect(encountersApi.list).not.toHaveBeenCalled();
  expect(charactersV3Api.listPreviews).not.toHaveBeenCalled();
});
it('preserves public roll command identity across remount and network retry', async () => {
  const roll = vi.mocked(campaignsApi.roll);
  roll.mockRejectedValueOnce(new Error('offline'));
  await render(true);
  const submit = () => node.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await act(async () => { submit(); });
  const command = roll.mock.calls[0];
  expect(command[4]).toBe(true);
  await act(async () => root.unmount()); root = createRoot(node);
  await render(true);
  expect(node.textContent).toContain('Узнать результат');
  await act(async () => { submit(); });
  expect(roll.mock.calls[1]).toEqual(command);
  expect(sessionStorage.length).toBe(0);
});
it('orders the current game ahead of future sessions and newest history', async () => {
  await act(async () => root.render(<SessionIndex onSelect={vi.fn()} files={[
    { ...file, id: 'a', name: 'Апрель', session: { date: '2027-04-04', phase: 'done' } },
    { ...file, id: 'b', name: 'Май', session: { date: '2027-05-04', phase: 'done' } },
    { ...file, id: 'c', name: 'Сейчас', session: { date: '', phase: 'live' } },
    { ...file, id: 'd', name: 'Потом', session: { date: '', phase: 'planned' } },
  ]} />));
  expect(Array.from(node.querySelectorAll('button > span:first-child'), item => item.textContent)).toEqual(['Сейчас', 'Потом', 'Май', 'Апрель']);
});
it('preserves a concurrent draft and never acknowledges the other tab’s changes', () => {
  const second = { ...file, name: 'Из второй вкладки' };
  const newer = { ...file, name: 'Продолжаю печатать' };
  writeDraft('draft', file);
  writeDraft('draft', newer);
  localStorage.setItem('draft', JSON.stringify(second));
  acknowledgeSave('draft', file, { ...file, revision: 2 });
  expect(readDraft('draft')).toMatchObject({ name: newer.name, revision: 2 });
  writeDraft('draft');
  expect(readDraft('draft')).toEqual(second);
});
it('treasury shows canonical item references with read-only amounts and allows changes in master mode', async () => {
  const treasury: CampaignFile = { ...file, kind: 'treasury', content: {
    coins: { pp: 1, gp: 33, ep: 0, sp: 0, cp: 0 }, items: [{ id: 'quiver', quantity: 5 }],
  } };
  await act(async () => root.render(<Treasury file={treasury} editing={false} onChange={change} />));
  expect(node.textContent).toContain('quiver');
  expect(node.textContent).toContain('× 5');
  expect(node.querySelector('input,button')).toBeNull();
  await act(async () => root.render(<Treasury file={treasury} editing onChange={change} />));
  await act(async () => node.querySelector<HTMLButtonElement>('[aria-label="Убрать предмет · строка 1"]')!.click());
  expect(change).toHaveBeenCalledWith({ ...treasury, content: { ...treasury.content, items: [] } });
});
