// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QuickSearch, ResumeLinks, SearchButton } from './QuickSearch';
import { recent, recordVisit } from './destinations';
import { laboratoryKey } from '../../solo-combat/laboratoryStorage';

const mock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), campaigns: vi.fn(), enabled: false, user: { id: 'alice' } as { id:string } | null }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({user:mock.user}) }));
vi.mock('../../api/client', () => ({ apiClient: {get:mock.get, post:mock.post} }));
vi.mock('../../campaigns/availability', () => ({ campaignsEnabled: () => mock.enabled }));
vi.mock('../../campaigns/api', () => ({ campaignsApi: {list:mock.campaigns} }));
(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const hero='deadbeef-0000-4000-8000-000000000001';
const rows = [
  {id:hero,kind:'character',name:'Охотница'},
  {id:'run',kind:'battle',name:'Воин'},
];
let root: ReturnType<typeof createRoot>;
let node: HTMLDivElement;
function Path() {return <p>{useLocation().pathname}</p>;}
function render() {return act(async () => root.render(<MemoryRouter><QuickSearch/><SearchButton/><ResumeLinks/><Path/></MemoryRouter>));}
beforeEach(() => {
  node = document.createElement('div'); document.body.appendChild(node);
  root = createRoot(node);
  mock.enabled=false; mock.user={id:'alice'};
  mock.get.mockResolvedValue({data:{results:rows}});
  mock.campaigns.mockResolvedValue([{id:'story',name:'Поход'}]);
  HTMLDialogElement.prototype.showModal=function(){ this.open=true; };
  HTMLDialogElement.prototype.close=function(){ this.open=false; };
});
afterEach(async () => {
  await act(async () => root.unmount());
  node.remove(); vi.clearAllMocks(); localStorage.clear(); vi.useRealTimers();
});
it('limits recent routes to current access, keeps local lab visits separate, and never saves share tokens', async () => {
  recordVisit('alice','/campaigns/share/'+hero,'?code=secret');
  expect(localStorage.length).toBe(0);
  recordVisit('alice','/combat-lab/'+hero,'?token=secret');
  expect(localStorage.getItem(localStorage.key(0)!)).not.toContain('secret');
  localStorage.setItem(laboratoryKey(hero),'{}');
  await render();
  expect(node.querySelector('nav a')?.getAttribute('href')).toBe('/combat-lab/'+hero);
  expect(node.querySelector('a[href="/roguelike/run?resume=combat"]')).not.toBeNull();
  expect(mock.campaigns).not.toHaveBeenCalled();
  mock.enabled=true;
  const links=await recent('bob',new AbortController().signal);
  expect(links.some(link=>link.kind==='lab')).toBe(false);
  expect(links.some(link=>link.kind==='campaign')).toBe(true);
  mock.user=null;
  await render();
  expect(node.querySelector('nav')).toBeNull();
});
it('opens from Russian keyboard, debounces, ignores stale replies and follows an entity by Enter', async () => {
  vi.useFakeTimers(); mock.user=null;
  let resolve!: (value:unknown)=>void;
  mock.post.mockReturnValueOnce(new Promise(done=>{resolve=done;}))
    .mockResolvedValueOnce({data:{results:[{name:'Лёд',kind:'spell',id:'frost'}]}});
  await render();
  expect(mock.get).not.toHaveBeenCalled();
  await act(async()=>{document.dispatchEvent(new KeyboardEvent('keydown',{ctrlKey:true,key:'л',code:'KeyK'}));});
  const field=node.querySelector('input')!;
  expect(document.activeElement).toBe(field);
  const type = (value:string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set?.call(field,value);
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await type('ледяной');
  expect(mock.post).not.toHaveBeenCalled();
  await act(async()=>{await vi.advanceTimersByTimeAsync(250);});
  await type('ЛЁД');
  expect(mock.post.mock.calls[0][2].signal.aborted).toBe(true);
  await act(async()=>{await vi.advanceTimersByTimeAsync(250);resolve({data:{results:[]}});});
  expect(node.querySelector('[aria-selected=true]')?.getAttribute('href')).toBe('/entity/spells/frost');
  await act(async()=>{field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));});
  expect(node.querySelector('p')?.textContent).toBe('/entity/spells/frost');
  expect(node.querySelector('dialog')).toBeNull();
});
it('keeps section links usable when the API is down and makes a dialog available without a keyboard', async()=>{
  vi.useFakeTimers();
  mock.get.mockRejectedValueOnce(Error('down')); mock.post.mockRejectedValueOnce(Error('down'));
  await render();
  await act(async()=>node.querySelector('button')!.click());
  const field=node.querySelector('input')!;
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set?.call(field,'Библиотека');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await act(async()=>{await vi.advanceTimersByTimeAsync(300);});
  expect(node.querySelector('[role=status]')?.textContent).toContain('Не удалось');
  expect(node.querySelector('a[href="/library"]')).not.toBeNull();
  await act(async()=>node.querySelector<HTMLButtonElement>('dialog button')!.click());
  expect(node.querySelector('dialog')).toBeNull();
});
