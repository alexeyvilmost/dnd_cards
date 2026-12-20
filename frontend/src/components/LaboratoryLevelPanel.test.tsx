// @vitest-environment jsdom
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {SoloCombatState} from '../solo-combat/types';
import LaboratoryLevelPanel from './LaboratoryLevelPanel';

const change = vi.hoisted(()=>vi.fn());
vi.mock('../solo-combat/laboratoryLevel',()=>({changeLaboratoryLevel:change}));
(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;

describe('laboratory level panel',()=>{
  let host:HTMLDivElement, root:Root;
  const restore=vi.fn(), busy=vi.fn();
  const state={characterId:'hero',world:{actors:{hero:{name:'Маг',character:{level:2}}}},outcome:'active'} as unknown as SoloCombatState;
  const render=(locked=false)=>act(async()=>root.render(
    <LaboratoryLevelPanel state={state} locked={locked} onRestore={restore} setBusy={busy} />));
  const picker=()=>host.querySelector('select')!;
  const apply=()=>host.querySelector<HTMLButtonElement>('.lab-level__apply')!;
  const tiers=()=>Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'));
  beforeEach(()=>{vi.clearAllMocks();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();});

  it('switches all tiers or a custom level and waits for Apply before reloading',async()=>{
    await render();
    expect(picker().value).toBe('2');
    expect(picker().options).toHaveLength(20);
    expect(apply().disabled).toBe(true);
    expect(tiers().map(button=>button.textContent)).toEqual(['1','5','11','17']);
    for (const tier of tiers()) {
      await act(async()=>tier.click());
      expect(tier.getAttribute('aria-pressed')).toBe('true');
      expect(picker().value).toBe(tier.textContent);
    }
    await act(async()=>{picker().value='20';picker().dispatchEvent(new Event('change',{bubbles:true}));});
    expect(change).not.toHaveBeenCalled();
    await act(async()=>apply().click());
    expect(change).toHaveBeenCalledExactlyOnceWith(state,20,expect.any(Function));
    expect(busy.mock.calls).toEqual([[true],[false]]);
    expect(restore).toHaveBeenCalledOnce();
  });

  it('respects scene locks and displays projection errors without losing the open scene',async()=>{
    await render(true);
    expect([picker(),...tiers(),apply()].every(control=>control.disabled)).toBe(true);
    await render();
    await act(async()=>tiers()[1].click());
    change.mockRejectedValueOnce(Error('Сцена изменилась'));
    await act(async()=>apply().click());
    expect(host.querySelector('[role=alert]')?.textContent).toBe('Сцена изменилась');
    expect(restore).not.toHaveBeenCalled();
    expect(busy).toHaveBeenLastCalledWith(false);
  });
});
