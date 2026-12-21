// @vitest-environment jsdom
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {Link,MemoryRouter,Route,Routes} from 'react-router-dom';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import {bustPrefix,clearApiCache} from '../api/apiCache';
import {EntityDetailContext} from '../contexts/entityDetail';
import EntityPage from './EntityPage';

const api = vi.hoisted(()=>({get:vi.fn(),post:vi.fn(),put:vi.fn(),delete:vi.fn()}));
const session = vi.hoisted(()=>({id:'owner',admin:false}));
vi.mock('../api/client',()=>({apiClient:api}));
vi.mock('../contexts/AuthContext',()=>({useOptionalAuth:()=>({user:{id:session.id,is_admin:session.admin}})}));
vi.mock('../hooks/useContentPermissions',()=>({useContentPermissions:()=>({
  canEdit:(entity:{author?:string})=>session.admin||entity.author===session.id,
})}));
vi.mock('../components/CanonicalEntityPreview',()=>({default:()=>null}));
vi.mock('../components/EntityTags',()=>({default:()=>null}));
vi.mock('../components/ReviewStatusEditor',()=>({default:()=>null}));
vi.mock('../components/EntityProgressionTable',()=>({default:()=>null}));
vi.mock('../components/EntityOriginProfile',()=>({default:()=>null}));
vi.mock('../components/ActionPreview',()=>({default:({action}:{action:{name:string}})=><div data-preview>{action.name}</div>}));
vi.mock('../components/SpellPreview',()=>({default:()=>null}));
vi.mock('../components/EffectPreview',()=>({default:()=>null}));
vi.mock('../components/CardPreview',()=>({default:()=>null}));
vi.mock('../components/ItemPreview',()=>({default:()=>null}));
vi.mock('../utils/formattedText',()=>({FormattedText:({text}:{text:string})=><p>{text}</p>}));

(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLDivElement,root:Root;
const source={entity_type:'action',entity_id:'a',name:'Действие',paths:['mechanics.actions[1]']};
const fields={references:[],referenced_by:[{...source,level:3},{...source,level:7}]};
const empty={references:[],referenced_by:[]};
const entity={id:'e',name:'Проверяемая сущность',description:'Исходное описание',author:'owner',mechanics:{grants:[]},...empty};
const tick=async()=>act(async()=>{await vi.advanceTimersByTimeAsync(1);});
async function show(kind='effects',readOnly=false){
  await act(async()=>root.render(
    <MemoryRouter initialEntries={['/entity/'+kind+'/e']}>
      <EntityDetailContext.Provider value={{openEntity:vi.fn(),readOnly}}>
        <Routes>
          <Route path="/entity/:type/:id" element={<><Link to="/entity/effects/other">Другая запись</Link><EntityPage/></>}/>
          <Route path="/library" element={<h2>Библиотека</h2>}/>
        </Routes>
      </EntityDetailContext.Provider>
    </MemoryRouter>
  ));
}
const button=(text:string)=>[...host.querySelectorAll('button')].find(row=>row.textContent===text)!;
const click=async(text:string)=>act(async()=>button(text).click());
const confirm=()=>button('Подтвердить удаление');
const acknowledge=()=>act(async()=>host.querySelector<HTMLInputElement>('.entity-references__ack input')!.click());
const refs=(kind='effect')=>'/api/entity-references/'+kind+'/e';

beforeEach(()=>{
  vi.useFakeTimers();vi.resetAllMocks();clearApiCache();localStorage.clear();
  session.id='owner';session.admin=false;
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  api.get.mockImplementation(async(path:string)=>({data:path.startsWith('/api/entity-references') ? fields :
    path==='/api/actions/a'? {id:'a',name:'Действие'} :
    path==='/api/passive-presentations'? {passives:[{key:'e',name:'Пассив'}]} :
    path.endsWith('/other')? {...entity,id:'other',name:'Другая сущность'} : entity}));
  api.delete.mockResolvedValue({data:{}});
  api.put.mockResolvedValue({data:entity});
});
afterEach(async()=>{
  await act(async()=>root.unmount());host.remove();
  vi.useRealTimers();vi.restoreAllMocks();localStorage.clear();
});

describe('entity authoring impact',()=>{
  it('only opens history for the editor and reloads the canonical entity after a restore',async()=>{
    const url='/api/catalog-versions/effect/e';
    const rows=[2,1].map(n=>({revision:n,version_id:String(n),created_at:'2026-10-01T10:00:00Z',kind:'edit',changed_fields:['name']}));
    let restored=false;
    api.get.mockImplementation(async(path:string)=>({data:path===url?{head:'2',versions:rows}:
      path.startsWith(url+'/')?{head:'2',snapshot:{name:path.endsWith('/1')?'Прежде':'Сейчас'}}:
        path===refs()?empty:restored?{...entity,name:'Прежде'}:entity}));
    api.post.mockImplementation(async()=>{restored=true;return {data:{revision:3}};});
    await show();
    expect(api.get).not.toHaveBeenCalledWith(url);
    await click('История версий');
    await click('Восстановить версию 1');await tick();
    await click('Подтвердить восстановление');
    expect(host.querySelector('h1')?.textContent).toBe('Прежде');
    expect(host.textContent).toContain('Версия восстановлена');
    expect(host.querySelector('[role=dialog]')).toBeNull();
    await click('История версий');
    session.id='reader';await show();
    expect(host.querySelector('[role=dialog]')).toBeNull();
    expect(button('История версий')).toBeUndefined();
    session.id='owner';await show('effects',true);
    expect(button('История версий')).toBeUndefined();
  });
  it('uses the incoming index in the editor, preserves draft navigation, excludes metadata from saves',async()=>{
    const open=vi.spyOn(window,'open').mockReturnValue(null);
    await show();
    expect(api.get).not.toHaveBeenCalledWith(refs());
    await click('Редактировать');await tick();
    expect(api.get).toHaveBeenCalledWith(refs());
    const impact=host.querySelector('.entity-references--impact')!;
    expect(impact.textContent).toContain('Зависимых сущностей — 1');
    expect(impact.querySelectorAll('.entity-references__item')).toHaveLength(2);
    expect(impact.textContent).toContain('Уровень 3');expect(impact.textContent).toContain('Уровень 7');
    const item=impact.querySelector<HTMLButtonElement>('.entity-references__item button')!;
    await act(async()=>item.focus());
    expect(document.querySelector('[data-preview]')?.textContent).toBe('Действие');
    await act(async()=>item.click());
    expect(open).toHaveBeenCalledWith('/entity/actions/a','_blank','noopener,noreferrer');
    expect(button('Сохранить')).toBeDefined();
    await click('Сохранить');
    expect(api.put).toHaveBeenCalledWith('/api/effects/e',{name:entity.name,description:entity.description,mechanics:entity.mechanics});
    expect(host.querySelector('.entity-references--impact')).toBeNull();
  });

  it('loads live incoming links before deletion, counts entities once, and invalidates a prior acknowledgement',async()=>{
    await show();await click('Удалить');
    expect(confirm().disabled).toBe(true);
    await tick();expect(confirm().disabled).toBe(true);
    await acknowledge();expect(confirm().disabled).toBe(false);
    await act(async()=>bustPrefix('/api/classes'));
    expect(confirm().disabled).toBe(true);
    await tick();expect(confirm().disabled).toBe(true);
    expect(api.delete).not.toHaveBeenCalled();
    await acknowledge();await click('Подтвердить удаление');
    expect(api.delete).toHaveBeenCalledExactlyOnceWith('/api/effects/e');
    expect(host.textContent).toContain('Библиотека');
  });

  it('allows cancellation with Escape, rejects incomplete projections, retries a failed index and surfaces server refusal',async()=>{
    await show();await click('Удалить');
    await act(async()=>{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));});
    expect(host.querySelector('[role=dialog]')).toBeNull();
    api.get.mockResolvedValueOnce({data:{references:[]}}).mockRejectedValueOnce(Error('Сервис недоступен')).mockResolvedValueOnce({data:empty});
    await click('Удалить');await tick();
    expect(host.textContent).toContain('Список зависимостей неполный');expect(confirm().disabled).toBe(true);
    await click('Повторить');await tick();
    expect(host.textContent).toContain('Сервис недоступен');expect(confirm().disabled).toBe(true);
    await click('Повторить');await tick();
    expect(confirm().disabled).toBe(false);expect(api.delete).not.toHaveBeenCalled();
    api.delete.mockRejectedValueOnce(new Error('Нет прав на удаление'));
    await click('Подтвердить удаление');
    expect(host.querySelector('[role=dialog] [role=alert]')?.textContent).toBe('Нет прав на удаление');
    await click('Отмена');expect(host.querySelector('[role=dialog]')).toBeNull();
  });

  it('rechecks the list on return from a linked tab and avoids loading the entire catalog upfront',async()=>{
    const incoming=Array.from({length:15},(_,index)=>({...source,entity_id:'a'+index}));
    await show();
    api.get.mockResolvedValueOnce({data:{...fields,referenced_by:incoming}});
    await click('Удалить');await tick();
    expect(host.querySelectorAll('.entity-references--impact .entity-references__item')).toHaveLength(8);
    await click('Показать ещё 7');
    expect(host.querySelectorAll('.entity-references--impact .entity-references__item')).toHaveLength(15);
    await acknowledge();expect(confirm().disabled).toBe(false);
    await act(async()=>{window.dispatchEvent(new Event('focus'));});
    expect(confirm().disabled).toBe(true);
    await tick();expect(confirm().disabled).toBe(true);
    expect(host.textContent).toContain('Зависимых сущностей — 1');
  });

  it('allows an owner to explicitly proceed when their private item is not listed in the public index',async()=>{
    await show('cards');
    api.get.mockRejectedValueOnce(Object.assign(Error('Сущность не найдена'),{status:404}));
    await click('Удалить');await tick();expect(confirm().disabled).toBe(true);
    expect(host.textContent).toContain('Удалить предмет без проверки зависимостей');
    await acknowledge();expect(confirm().disabled).toBe(false);
    await click('Отмена');expect(api.delete).not.toHaveBeenCalled();
  });

  it('clears drafts and the delete prompt on identity, route or permission changes',async()=>{
    await show();await click('Удалить');await tick();
    expect(host.textContent).toContain('Зависимых сущностей');
    session.id='reader';await show();await tick();
    expect(host.querySelector('[role=dialog]')).toBeNull();expect(button('Удалить')).toBeUndefined();
    expect(button('Редактировать')).toBeUndefined();
    session.id='owner';await show('effects',true);
    expect(button('Редактировать')).toBeUndefined();expect(button('Удалить')).toBeUndefined();
    await show();await click('Удалить');
    await act(async()=>host.querySelector<HTMLAnchorElement>('a')!.click());await tick();
    expect(host.textContent).toContain('Другая сущность');expect(host.querySelector('[role=dialog]')).toBeNull();
    expect(api.delete).not.toHaveBeenCalled();
  });

  it('retains the passive edit permission and never offers to delete a passive',async()=>{
    session.admin=true;await show('passives');
    expect(button('Удалить')).toBeUndefined();
    await click('Редактировать');await tick();
    expect(api.get).toHaveBeenCalledWith(refs('passive'));expect(button('Сохранить')).toBeDefined();
  });
});
