// @vitest-environment jsdom
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import RoguelikePage from './RoguelikePage';
import {roguelikeApi} from '../roguelike/api';
import {characterTemplatesApi} from '../character/templatesApi';

(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const fixtures=vi.hoisted(()=>{
 const characters=Array.from({length:9},(_,index)=>({id:`hero-${index}`,name:`Герой ${index}`,class_id:index===4?'wizard':index===5?'cleric':'fighter',race_id:'human',level:1,access_mode:'owner',character_type:'free',system_id:'dnd5e',ruleset_version:'2024'}));
 const auras = [
   {id:'welcome', name:'Помощь', description:'Текущая аура', mechanics:{journey:{}}},
   {id:'solo', name:'Одиночество', mechanics:{journey:{max_party_size:1}}},
 ];
 const party = {
   id:'urvin-win', mode:'urvin', character_id:'clone', source_character_id:'hero-6',
   status:'victory', phase:'ended', experience:14000, encounters_won:11, attempt:2,
   game_clock_hours:9, game_clock_remainder_seconds:125, created_at:'2026-03-22T13:00:00Z',
   journey:{aura:{id:'welcome', name:'Старая аура'}, aura_active:false},
   characters:[
     {...characters[6], id:'clone', level:6, source_template_id:'archer'},
     {...characters[0], id:'direct-preset', level:6, source_template_id:'preset', name:'Элла'},
   ],
   party:{members:[
     {character_id:'clone', source_character_id:'hero-6'},
     {character_id:'direct-preset', source_character_id:'direct-preset'},
   ]},
 };
 return {characters, party, auras};
});
vi.mock('../character/api',()=>({charactersV3Api:{list:vi.fn(async()=>fixtures.characters)},characterV3ErrorMessage:()=> 'Ошибка'}));
vi.mock('../api/client',()=>({classesApi:{getClass:vi.fn(async(id:string)=>({name:id==='wizard'?'Волшебник':id==='cleric'?'Жрец':'Воин'}))},racesApi:{getRace:vi.fn(async()=>({name:'Человек'}))}}));
vi.mock('../api/entityTags',()=>({merchantSettingsApi:{get:vi.fn(async()=>({can_manage:false}))}}));
vi.mock('../components/RunPartyCamp',()=>({default:()=>null}));
vi.mock('../components/MerchantSettingsDialog',()=>({default:()=>null}));
vi.mock('../roguelike/api',()=>({roguelikeApi:{repeatStart:vi.fn(async()=> 'restored'),challenge:vi.fn(async()=>({code:'U1-ABC',aura_id:'welcome',difficulty:'hard',templates:[{template_id:'preset',name:'Мечник'}]})),remove:vi.fn(async()=>undefined),modes:vi.fn(async()=>({id:'urvin',auras:fixtures.auras})),create:vi.fn(async()=>({id:'new-run'})),listSelection:vi.fn(async()=>({unavailable_source_character_ids:['hero-6'],runs:[
  {id:'party-run',source_character_id:'hero-7',characters:fixtures.characters.slice(0,3),experience:150,encounters_won:2,attempt:1,status:'active',phase:'camp'},
  {id:'solo-run',character_id:'solo',source_character_id:'hero-3',character:{...fixtures.characters[3],id:'solo'},experience:0,encounters_won:0,attempt:2,status:'defeat',phase:'ended'},
  fixtures.party,
  {...fixtures.party,id:'old-party',status:'defeat',encounters_won:4,journey:{aura:{id:'solo'},challenge_code:'U1-SAVED'}},
  {...fixtures.party,id:'missing',status:'abandoned',encounters_won:2,
    characters:[fixtures.party.characters[0],{...fixtures.party.characters[1],source_template_id:'removed'}]},
  {...fixtures.party,id:'missing-hero',status:'defeat',encounters_won:1,
    party:{members:[{character_id:'clone',source_character_id:'no-access'},fixtures.party.party.members[1]]}},
 ]}))}}));
vi.mock('../character/templatesApi',()=>({characterTemplatesApi:{copy:vi.fn(async(id:string)=>({id:`copy-${id}`})),list:vi.fn(async()=>({templates:[{id:'preset',name:'Мечник',preset_key:'swordsman',character:fixtures.characters[0]},{id:'archer',name:'Лучник',preset_key:'archer',character:fixtures.characters[1]}],can_manage:false}))}}));
let root:Root,container:HTMLDivElement;
beforeEach(async()=>{container=document.createElement('div');document.body.append(container);root=createRoot(container);await act(async()=>{root.render(<MemoryRouter><RoguelikePage/></MemoryRouter>);});});
afterEach(async()=>{await act(async()=>root.unmount());container.remove();vi.clearAllMocks();});

async function repeatRun(id: string) {
 const entry = container.querySelector(`[href="/roguelike/${id}"]`)!.closest('.roguelike-run-entry')!;
 await act(async () => [...entry.querySelectorAll('button')].find(row => row.textContent === 'Повторить состав')!.click());
}
async function click(label:string) {
 const button=[...container.querySelectorAll('button')].find(row=>row.textContent===label)!;
 await act(async()=>button.click());
}

it('confirms a private start and retries a lost reply using the same operation', async () => {
  expect(container.textContent).not.toContain('Повторить старт');
  const normal = vi.mocked(roguelikeApi.listSelection);
  const previous = await normal();
  const runs = previous.runs.map(run => ({...run, can_repeat_start: run.id === 'missing-hero' || run.id === 'old-party'}));
  normal.mockResolvedValueOnce({...previous, runs});
  await act(async () => root.render(<MemoryRouter key="repeat"><RoguelikePage/></MemoryRouter>));
  expect([...container.querySelectorAll('button')].filter(row => row.textContent === 'Повторить старт')).toHaveLength(1);
  await click('Повторить старт');
  expect(container.textContent).toContain('Маршрут будет новым');
  await click('Отмена');
  expect(roguelikeApi.repeatStart).not.toHaveBeenCalled();
  await click('Повторить старт');
  vi.mocked(roguelikeApi.repeatStart).mockRejectedValueOnce(new Error('Связь прервалась'));
  await click('Начать заново');
  expect(container.textContent).toContain('Связь прервалась');
  normal.mockResolvedValueOnce({...previous, runs});
  await act(async () => root.render(<MemoryRouter key="reload"><RoguelikePage/></MemoryRouter>));
  await click('Повторить запрос');
  const calls = vi.mocked(roguelikeApi.repeatStart).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[0]).toEqual(['missing-hero', expect.stringMatching(/^[0-9a-f-]{36}$/)]);
  expect(calls[1]).toEqual(calls[0]);
  expect(roguelikeApi.create).not.toHaveBeenCalled();
  expect(characterTemplatesApi.copy).not.toHaveBeenCalled();
});

it('keeps challenge conditions independent from selected personal heroes and custom names',async()=>{
 await repeatRun('urvin-win');
 await click('Создать испытание');
 expect(container.querySelector('.run-party-selection')).toBeNull();
 await click('Высокая');
 await click('Начать испытание · 1');
 expect(roguelikeApi.create).toHaveBeenCalledExactlyOnceWith([],{mode:'urvin',difficulty:'hard',challenge:true,aura_id:'welcome',templates:[{template_id:'preset',name:'Мечник'}]});
});

it('previews shared conditions, clears stale previews, then starts by code alone',async()=>{
 await repeatRun('urvin-win');
 await click('По коду');
 const input=container.querySelector<HTMLInputElement>('[aria-label="Код испытания"]')!;
 const type=async(value:string)=>act(async()=>{
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value);
   input.dispatchEvent(new Event('input',{bubbles:true}));
 });
 await type('U1-ABC');
 await click('Проверить код');
 expect(container.querySelector('.urvin-recipe')?.textContent).toContain('Высокая сложность');
 expect(roguelikeApi.create).not.toHaveBeenCalled();
 await type('U1-ABD');
 expect(container.querySelector('.urvin-recipe')).toBeNull();
 await type('U1-ABC');
 await click('Проверить код');
 await click('Начать испытание');
 expect(roguelikeApi.create).toHaveBeenCalledExactlyOnceWith([],{mode:'urvin',challenge_code:'U1-ABC'});
});

it('restores a code from history even if the player edited the same entry before',async()=>{
 await click('Пройти по коду');
 const input=()=>container.querySelector<HTMLInputElement>('[aria-label="Код испытания"]')!;
 expect(input().value).toBe('U1-SAVED');
 await act(async()=>{
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input(),'U1-EDITED');
   input().dispatchEvent(new Event('input',{bubbles:true}));
 });
 expect(input().value).toBe('U1-EDITED');
 await click('Пройти по коду');
 expect(input().value).toBe('U1-SAVED');
 expect(roguelikeApi.create).not.toHaveBeenCalled();
});

it('keeps ongoing runs outside the filtered history and counts only saved results', async () => {
 const history = container.querySelector('.run-history')!;
 const tally = () => [...history.querySelectorAll('.run-history-totals strong')].map(element => Number(element.textContent));
 expect(history.querySelector('[href="/roguelike/party-run"]')).toBeNull();
 expect(history.querySelector('[href="/roguelike/urvin-win"]')?.textContent).toContain('9 ч 2 мин 5 с');
 expect(tally()).toEqual([5,1,3,18]);
 const [mode,result] = history.querySelectorAll('select');
 await act(async () => {result.value='victory'; result.dispatchEvent(new Event('change', {bubbles:true}));});
 expect(tally()).toEqual([1,1,0,11]);
 await act(async () => {mode.value='classic'; mode.dispatchEvent(new Event('change', {bubbles:true}));});
 expect(tally()).toEqual([0,0,0,0]);
 expect(history.textContent).toContain('Для этих условий пока нет забегов.');
 expect(container.querySelector('[href="/roguelike/party-run"]')).not.toBeNull();
});

it('prefills the current personal source and direct preset, then creates a fresh run only on confirmation', async () => {
 const before = structuredClone(fixtures.party);
 await repeatRun('urvin-win');
 expect(roguelikeApi.create).not.toHaveBeenCalled();
 expect(container.querySelector('.run-party-selection input:checked')?.closest('label')?.textContent).toContain('Герой 6');
 expect(container.querySelector('.run-preset-row input:checked')?.closest('label')?.textContent).toContain('Мечник');
 expect(container.querySelector('.urvin-aura-picker')?.textContent).toContain('Текущая аура');
 await act(async () => container.querySelector<HTMLButtonElement>('.run-start-footer button')!.click());
 expect(container.querySelector<HTMLInputElement>('[role="dialog"] input')?.value).toBe('Элла');
 await act(async () => container.querySelector<HTMLButtonElement>('[role="dialog"] .roguelike-primary')!.click());
 expect(roguelikeApi.create).toHaveBeenCalledExactlyOnceWith(['hero-6'],{
   mode:'urvin', aura_id:'welcome', templates:[{template_id:'preset', name:'Элла'}],
 });
 expect(characterTemplatesApi.copy).not.toHaveBeenCalled();
 expect(fixtures.party).toEqual(before);
});

it('requires a new aura when its current party size limit excludes the group', async () => {
 await repeatRun('old-party');
 expect(container.querySelector<HTMLButtonElement>('.run-start-footer button')!.disabled).toBe(true);
 expect(container.textContent).toContain('Выберите доступную стартовую ауру');
 await repeatRun('solo-run');
 await act(async () => container.querySelector<HTMLButtonElement>('.run-start-footer button')!.click());
 expect(roguelikeApi.create).toHaveBeenCalledExactlyOnceWith(['hero-3']);
});

it.each(['missing','missing-hero'])('keeps the previous selection intact when a source is absent (%s)', async id => {
 await repeatRun('solo-run');
 await repeatRun(id);
 expect(container.querySelector('.run-entry-message')?.textContent).toMatch(/недоступен|пресет/);
 expect(container.querySelectorAll('input:checked')).toHaveLength(1);
 expect(container.querySelector('input:checked')?.closest('label')?.textContent).toContain('Герой 3');
 expect(roguelikeApi.create).not.toHaveBeenCalled();
});
it('places presets then personal characters in the left column, with group participants on the right',()=>{
 const columns=container.querySelectorAll('.roguelike-start-columns > section');expect(columns).toHaveLength(2);
 expect(columns[0].querySelector('h2')?.textContent).toBe('Начать новый забег');
 expect(columns[1].querySelector('h2')?.textContent).toBe('Продолжить забег');
 expect(columns[0].querySelector('.run-preset-row')?.textContent).toContain('Мечник | Человек | Воин — 1');
 expect(columns[0].textContent!.indexOf('Мечник')).toBeLessThan(columns[0].textContent!.indexOf('Ваши персонажи'));
 expect(columns[0].textContent).not.toMatch(/КД|Хиты/);
 const party=columns[1].querySelector('[href="/roguelike/party-run"]')!;
 expect(party.querySelectorAll('.run-character-identity')).toHaveLength(3);
 expect(party.textContent).toContain('Герой 2');expect(party.textContent).toContain('В лагере');
 expect(columns[1].querySelector('[href="/roguelike/solo-run"]')?.textContent).toContain('Поражение');
});
it('creates a group entirely from presets through one naming dialog',async()=>{
 for(const box of container.querySelectorAll<HTMLInputElement>('.run-preset-row input')) await act(async()=>box.click());
 await act(async()=>container.querySelector<HTMLButtonElement>('.run-start-footer button')!.click());
 const dialog=container.querySelector('[role="dialog"]')!;expect(dialog).not.toBeNull();
 const launch=[...dialog.querySelectorAll('button')].find(button=>button.textContent==='Создать и начать забег');
 expect(launch).toBeDefined();expect(launch!.disabled).toBe(false);
 expect(dialog.querySelectorAll('input')).toHaveLength(2);
 await act(async()=>launch!.click());
 expect(characterTemplatesApi.copy).not.toHaveBeenCalled();
 expect(roguelikeApi.create).toHaveBeenCalledWith([],{templates:[{template_id:'preset',name:'Мечник'},{template_id:'archer',name:'Лучник'}]});
});
it('keeps the six-member limit and submits selected personal characters',async()=>{
 const boxes=[...container.querySelectorAll<HTMLInputElement>('.run-party-selection input')];expect(boxes).toHaveLength(9);
 expect(container.querySelector('.run-party-selection')?.textContent).toContain('Герой 4');
 expect(container.querySelector('.run-party-selection')?.textContent).toContain('Герой 5');
 for(const box of boxes.slice(0,6)) await act(async()=>box.click());
 expect(boxes[6].disabled).toBe(true);
 const launch=[...container.querySelectorAll('button')].find(button=>button.textContent==='Начать забег · 6')!;
 await act(async()=>launch.click());
 expect(roguelikeApi.create).toHaveBeenCalledWith(fixtures.characters.slice(0,6).map(c=>c.id));
});
it('keeps source characters available for additional runs and combines presets with personal characters',async()=>{
 const personal=container.querySelector('.run-party-selection')!;
 expect(personal.textContent).toContain('Герой 6');expect(personal.textContent).toContain('Герой 7');
 await act(async()=>personal.querySelector<HTMLInputElement>('input')!.click());
 await act(async()=>container.querySelector<HTMLInputElement>('.run-preset-row input')!.click());
 await act(async()=>container.querySelector<HTMLButtonElement>('.run-start-footer button')!.click());
 const dialog=container.querySelector('[role="dialog"]')!;expect(dialog.textContent).toContain('Также в группе: Герой 0');
 await act(async()=>dialog.querySelector<HTMLButtonElement>('.roguelike-primary')!.click());
 expect(characterTemplatesApi.copy).not.toHaveBeenCalled();
 expect(roguelikeApi.create).toHaveBeenCalledWith(['hero-0'],{templates:[{template_id:'preset',name:'Мечник'}]});
});
it('puts selection instructions in the shared hover preview rather than the page text',async()=>{
 expect(container.textContent).not.toContain('Выберите от 1 до 6');
 const help=container.querySelector('[aria-label="Как собрать группу"]')!;
 await act(async()=>help.dispatchEvent(new MouseEvent('mouseover',{bubbles:true})));
 expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('Можно сочетать пресеты и своих персонажей');
});

it('deletes a run after explicit confirmation and removes only that run from the collection',async()=>{
 const entry=container.querySelector('.roguelike-run-entry')!;
 await act(async()=>entry.querySelector<HTMLButtonElement>('button')!.click());
 expect(entry.textContent).toContain('Удалить');
 const confirm=[...entry.querySelectorAll('button')].find(button=>button.textContent==='Удалить забег')!;
 await act(async()=>confirm.click());expect(roguelikeApi.remove).toHaveBeenCalledExactlyOnceWith('party-run');
 expect(container.querySelector('[href="/roguelike/party-run"]')).toBeNull();expect(container.querySelector('[href="/roguelike/solo-run"]')).not.toBeNull();
});
