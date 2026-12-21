import {randomUUID} from 'node:crypto';
import {test, expect, connectAPI, copyPreset, hash, signIn, watchPageErrors} from './fixtures';
import {withBrowserUrvinFixture} from '../../scripts/testing/urvin-fixture.mjs';
import {declineUrvinCombatChoice} from '../../scripts/testing/urvin-acceptance.mjs';

test('Urvin restores a private start after an actual defeat and deleted source', async ({page, api, local}) => {
  const peer = await connectAPI(local, 'peer');
  const errors = watchPageErrors(page);
  await withBrowserUrvinFixture(async (fixture: any) => {
    const source = await copyPreset(api);
    const aura = fixture.mode.auras.find((entry: any) => entry.key === 'wealth');
    const runs = '/roguelike/runs';
    const initial = (await api.request('POST', runs, {
      mode: 'urvin', source_character_ids: [source.id], aura_id: aura.id, difficulty: 'hard',
    }, 201)).run;
    let run = initial;
    const command = async (type: string, payload: unknown = {}) => {
      const result = await api.request('POST', runs+'/'+run.id+'/commands', {type, payload, expected_revision: run.revision, command_id: randomUUID()});
      run = result.run;
    };
    await fixture.withCombatProfile('lethal', async () => {
      await command('enter_room', {node_id: 'r0-l0'});
      await command('initialize_combat');
    });
    for (let i=0; i<80 && run.status==='active'; i++) {
      const state = run.combat_state;
      const intent = declineUrvinCombatChoice(state) ?? {type: 'end_turn', actorId: state.characterId};
      await command('combat_intent', {intent});
    }
    expect(run.status).toBe('defeat');
    await api.request('DELETE', '/characters-v3/'+source.id);
    const old = await api.request('GET', runs+'/'+run.id);
    expect(old.run.can_repeat_start).toBe(true);
    expect(JSON.stringify(old).includes('private_start_v1')).toBe(false);
    await peer.request('POST', runs, {repeat_run_id:run.id, command_id:randomUUID()},404);
    await signIn(page, api);
    await page.goto('/roguelike/'+run.id);
    await expect(page.getByRole('button', {name:'Повторить с контрольной точки'})).toBeVisible();
    await page.getByRole('button', {name:'Повторить старт'}).click();
    await page.getByRole('button', {name:'Отмена', exact:true}).click();
    await page.goto('/roguelike');
    const row = page.locator('.run-history .roguelike-run-entry').filter({has:page.locator('a[href="/roguelike/'+run.id+'"]')});
    await row.getByRole('button',{name:'Повторить старт'}).click();
    await expect(row.getByText('Стартовая аура')).toBeVisible();
    const response = page.waitForResponse(r => r.url().endsWith('/api'+runs) && r.request().method()==='POST');
    await row.getByRole('button',{name:'Начать заново'}).click();
    const created = await response;
    expect(created.status()).toBe(201);
    const {run_id:id} = await created.json();
    const commandBody = created.request().postDataJSON();
    expect(Object.keys(commandBody).sort()).toEqual(['command_id','repeat_run_id']);
    expect((await api.request('POST',runs,commandBody,201)).run_id).toBe(id);
    await expect(page).toHaveURL(local.uiOrigin+'/roguelike/'+id);
    await expect(page.locator('.run-party-camp')).toBeVisible();
    await page.reload();
    await expect(page.locator('.run-party-camp')).toBeVisible();
    const next = (await api.request('GET',runs+'/'+id)).run;
    expect(next.id).not.toBe(run.id);
    expect(next.character_id).not.toBe(run.character_id);
    expect(next.source_character_id).toBe(next.character_id);
    expect(next.journey.aura.id).toBe(aura.id);
    expect(next.journey.difficulty).toBe('hard');
    expect(next.journey.nodes.every((node:any)=>!node.completed)).toBe(true);
    expect(next.attempt).toBe(1);
    expect(next.gold).toBe(initial.gold);
    expect(next.experience).toBe(0);
    for(const key of ['name','level','inventory_items','equipment','abilities','current_hp','resources','spell_ids']){
      expect(hash(next.character[key]), key).toBe(hash(initial.character[key]));
    }
    expect(hash(await api.request('GET',runs+'/'+run.id))).toBe(hash(old));
    await api.request('DELETE',runs+'/'+id);
    await api.request('DELETE',runs+'/'+run.id);
    errors();
  });
});
