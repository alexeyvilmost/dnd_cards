// @vitest-environment jsdom
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {assemble, type EntityBundle} from '../../character/assemble';
import {resolveCharacterRules} from '../../character/rules/resolveCharacterRules';
import {emptyDraft, type CharacterDraft} from '../../character/types';
import type {Background, CharacterClass, PassiveEffect, Race} from '../../types';
import ForgeBuildSummary, {forgeComparison} from './ForgeBuildSummary';

(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const klass = {id:'first',name:'Охотник',hit_die:'d10'} as CharacterClass;
const race = {id:'race',name:'Путник',speed:35} as Race;
const background = {id:'background',name:'Писарь',skill_proficiencies:['history']} as Background;
const draft = {...emptyDraft(),raceId:race.id,classId:klass.id,backgroundId:background.id,
  abilities:{con:14,dex:16,str:12,wis:13,int:12,cha:8},classSkillChoices:['athletics']};
const bundle:EntityBundle = {klass,race,background,actions:[],feats:[],spells:[],effects:[{
  origin:{kind:'race',id:race.id,name:race.name},
  effect:{id:'senses',name:'Чуткость',mechanics:{activation:{mode:'passive'},effects:[{resolution:'auto',result:[
    {kind:'modifier',op:'add',applies_to:{roll:'max_hp'},value:'2'},
    {kind:'grant_proficiency',prof:'skill',value:'perception'},
    {kind:'set_value',target:'ac_base',formula:'13+dex'},
  ]}]}} as unknown as PassiveEffect,
}]};
function build(input:CharacterDraft, data:EntityBundle) {
  const assembled = assemble(data,input);
  return {draft:input, assembled, ruleState:resolveCharacterRules({draft:input,assembled})};
}

describe('Forge live build summary',()=>{
  let host:HTMLDivElement, root:Root;
  beforeEach(()=>{ host=document.createElement('div');document.body.append(host);root=createRoot(host); });
  afterEach(async()=>{ await act(async()=>root.unmount());host.remove(); });
  const expand = ()=>act(async()=>host.querySelector('button')!.click());
  const stats = ()=>[...host.querySelectorAll('.forge-build-stats dd')].map(node=>node.textContent);

  it('explains passive and class contributions and reports all skill sources without altering the draft',async()=>{
    const snapshot = build(draft,bundle);
    const before = JSON.stringify(snapshot);
    await act(async()=>root.render(<ForgeBuildSummary {...snapshot} ready/>));
    expect(stats()).toEqual(['14','16','35 фт.']);
    expect(host.querySelector('button')?.textContent).toContain('(3)');
    await expand();
    const details = host.querySelector('.forge-build-details')!;
    expect(details.textContent).toContain('Максимум хитов · Охотник');
    expect(details.textContent).toContain('Чуткость');
    expect(details.textContent).toContain('Защита без доспехов');
    expect(details.textContent).toContain('Скорость, фт. · Путник');
    const rows = [...details.querySelectorAll('.forge-build-skills div')].map(node=>node.textContent);
    expect(rows).toEqual(['Атлетика +3Охотник','История +3Писарь','Восприятие +3Путник: Чуткость']);
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  it('compares resolved builds and clears totals, sources and changes as soon as the choice is removed', async()=>{
    const original = build(draft,bundle);
    const comparison = forgeComparison('raceId',original);
    const other = {id:'second',name:'Ходок',speed:40} as Race;
    const next = build({...draft,raceId:other.id},{...bundle,race:other,effects:[]});
    await act(async()=>root.render(<ForgeBuildSummary {...next} comparison={comparison} ready/>));
    expect(stats()).toEqual(['12 (-2)','13 (-3)','40 фт. (+5)']);
    expect(host.textContent).toContain('Утраченные навыки · Восприятие');
    await expand();
    const resetting = {...draft,raceId:null};
    await act(async()=>root.render(<ForgeBuildSummary {...next} draft={resetting} ready={false} comparison={comparison}/>));
    expect(stats()).toEqual([]);
    expect(host.textContent).not.toContain('Ходок');
    const cleared = build(resetting,{...bundle,race:null,effects:[]});
    await act(async()=>root.render(<ForgeBuildSummary {...cleared} ready comparison={comparison}/>));
    expect(stats()).toEqual(['12','13','—']);
    expect(host.textContent).not.toContain('Восприятие');
  });

  it('does not present engine fallback totals for an incomplete character',async()=>{
    const partial = build({...emptyDraft(),backgroundId:background.id},{...bundle,race:null,klass:null,effects:[]});
    await act(async()=>root.render(<ForgeBuildSummary {...partial} ready/>));
    expect(stats()).toEqual(['—','—','—']);
    await expand();
    expect(host.querySelector('dt b')).toBeNull();
    expect(host.textContent).toContain('История');
    expect(host.querySelector('.value-breakdown-panel')).toBeNull();
  });

  it('lists every contributing class without using the single-class hit die breakdown',async()=>{
    const second = {id:'wizard',name:'Звездочёт',hit_die:'d6'} as CharacterClass;
    const mixed = build({...draft,level:3,classLevels:{first:1,wizard:2}},{...bundle,classes:[klass,second]});
    await act(async()=>root.render(<ForgeBuildSummary {...mixed} ready/>));
    await expand();
    expect(stats()[0]).toBe(String(mixed.ruleState.maxHP));
    expect(host.textContent).toContain('Звездочёт · 2 ур. d6');
    expect(host.textContent).not.toContain('кость хитов');
  });
});
