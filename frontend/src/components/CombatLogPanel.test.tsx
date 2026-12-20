// @vitest-environment jsdom
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {CombatLogEntry,SoloCombatState} from '../solo-combat/types';
import CombatLogPanel from './CombatLogPanel';

(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;

const entry:CombatLogEntry={
  id:'attack',round:2,actorId:'hero',actorNames:{hero:'Жрец',enemy:'Гоблин'},
  text:'Жрец применил луч',records:[
    {kind:'engine',ordinal:1,sourceActorId:'hero',actorId:'hero',targetIds:['enemy'],event:{
      type:'roll',label:'Атака',roll:{kind:'d20',dice:[{sides:20,result:16},{sides:4,result:2,sign:-1,source:'Помеха от ауры'}],
        advantage:'none',modifiers:[{source:'Мастерство',value:3}],target:{type:'ac',value:16,
          breakdown:{value:16,parts:[{source:'Старый доспех',value:16}]}},total:17,outcome:'hit',text:'Итог 17'}}},
    {kind:'engine',ordinal:2,sourceActorId:'hero',actorId:'hero',targetIds:['enemy'],event:{
      type:'damage',amount:6,damageType:'fire',calculation:{beforeResistance:12,
        adjustments:[{level:'resistance',sourceEntityIds:['Огненная кожа']}]}}},
  ],
};

describe('combat journal disclosure',()=>{
  let host:HTMLDivElement, root:Root;
  const collapse=vi.fn();
  const render=(log:CombatLogEntry[])=>act(async()=>root.render(
    <CombatLogPanel state={{log,characterId:'hero',sideByActorId:{hero:'party',enemy:'enemy'},
      world:{actors:{hero:{name:'Новое имя'},enemy:{name:'Другая форма',ac:30}}}} as unknown as SoloCombatState}
      onCollapse={collapse}/>));
  beforeEach(()=>{host=document.createElement('div');document.body.append(host);root=createRoot(host);});
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();});

  it('keeps combat summaries visible and expands the selected historical calculation only',async()=>{
    await render([entry]);
    const [attack,damage]=host.querySelectorAll('details');
    expect(attack.open).toBe(false);
    expect(attack.querySelector('summary')?.textContent).toContain('Атака против КД 16');
    expect(attack.querySelector('.combat-log-dice')?.textContent).toContain('−2 · Помеха от ауры');
    expect(damage.querySelector('summary')?.textContent).toContain('Гоблин');
    expect(host.textContent).not.toContain('Другая форма');
    await act(async()=>attack.querySelector('summary')!.click());
    expect(attack.open).toBe(true);
    expect(attack.querySelector('dl')?.textContent).toContain('Старый доспех');
    expect(attack.querySelector('dl')?.textContent).toContain('Мастерство+3');
    expect(damage.open).toBe(false);
    await act(async()=>damage.querySelector('summary')!.click());
    expect(damage.querySelector('dl')?.textContent).toContain('СопротивлениеОгненная кожа');
    await render([entry,{id:'next',round:3,actorId:'hero',text:'Следующее действие'}]);
    expect(host.querySelectorAll('details[open]')).toHaveLength(2);
    await act(async()=>host.querySelector('button')!.click());
    expect(collapse).toHaveBeenCalledOnce();
  });

  it('renders legacy events without adding empty disclosure controls',async()=>{
    await render([{id:'old',round:1,actorId:'hero',text:'Ход',events:[{type:'turn_started'}]}]);
    expect(host.textContent).toContain('Начало хода');
    expect(host.querySelector('details')).toBeNull();
  });
});
