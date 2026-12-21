import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {test,expect,connectAPI,copyPreset,signIn,watchPageErrors} from './fixtures';

test('summons move between the sheet and a shared board without exposing private state',async({browser,page,local,api})=>{
  const gm=await connectAPI(local,'peer');
  const context=await browser.newContext({baseURL:local.uiOrigin,serviceWorkers:'block'});
  try {
    // The pinned catalog includes JSON data imported by the application.
    // Bundle that same source for Node instead of duplicating familiar stats.
    const outfile=join(local.registry.directory,'familiar-fixture.mjs');
    await build({
      entryPoints:[fileURLToPath(new URL('../src/battle/encounterSummons.fixture.ts',import.meta.url))],
      platform:'node',bundle:true,format:'esm',outfile,
    });
    const {familiarWorld}=await import(pathToFileURL(outfile).href);
    await local.isolateBrowser(context);
    const master=await context.newPage();
    const errors=[watchPageErrors(master),watchPageErrors(page)];
    await page.setViewportSize({width:390,height:844});
    const room=await gm.request('POST','/encounters/create',{creation_id:randomUUID(),name:'Общий бой призывов'},201);
    const path='/encounters/'+room.id;
    const {token}=await gm.request('POST',path+'/invite',{});
    await api.request('POST',path+'/join',{invite_token:token});
    const copy=await copyPreset(api);
    const hero=await api.request('GET','/characters-v3/'+copy.id);
    const runtime='/characters-v3/'+hero.id+'/runtime';
    function turn(form:string) {
      const world=familiarWorld(hero.id,form);
      return {canonical_rules_world_v1:{schemaVersion:1,primaryActorId:hero.id,rulesetContentHash:world.ruleset.contentHash,world}};
    }
    await api.request('PATCH',runtime,{expected_runtime_revision:hero.runtime_revision,turn_state:turn('owl')});
    await Promise.all([signIn(master,gm),signIn(page,api)]);
    await Promise.all([master,page].map(view=>view.goto('/encounter/'+room.id)));
    await page.getByRole('button',{name:'+ Персонаж'}).click();
    await page.getByRole('button',{name:new RegExp(hero.name)}).click();
    const owl=page.getByText('Сова',{exact:true});
    const label=page.getByText('Под вашим управлением',{exact:true});
    await expect(label).toBeVisible();
    await expect(owl).toBeVisible();
    await expect(page.getByText(/Своя инициатива/)).toBeVisible();
    const control=master.getByLabel('Управление существом «Сова»');
    await expect(control).toHaveValue(api.auth.user.id);
    await control.selectOption('');
    await expect(label).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Урон'})).toHaveCount(1);
    await api.request('PATCH',runtime,{turn_state:turn('cat')},409);
    await control.selectOption(api.auth.user.id);
    await expect(label).toBeVisible();
    const initiative=await page.getByText(/Своя инициатива/).innerText();
    await master.getByRole('button',{name:/Следующий ход/}).click();
    await page.reload();
    await expect(page.getByText(/Своя инициатива/)).toHaveText(initiative);
    await page.getByPlaceholder('кол-во').last().fill('9');
    await page.getByRole('button',{name:'Урон'}).last().click();
    await expect(owl).toHaveCount(0);
    await expect(control).toHaveCount(0);
    const after=await api.request('GET','/characters-v3/'+hero.id);
    expect(after.turn_state.canonical_rules_world_v1.world.actors[hero.id+':familiar'].familiarState.presence).toBe('disappeared_zero_hp');
    const current=await api.request('GET',path);
    const command={
      expected_seq:current.seq,command_id:randomUUID(),
      sheet:{character_id:hero.id,patch:{expected_runtime_revision:after.runtime_revision,turn_state:turn('cat')}},
      patches:[{actor_id:current.state.combatants[0].actorId,set:{hp:after.current_hp}}],
    };
    await api.request('POST',path+'/commands',command);
    await api.request('POST',path+'/commands',command);
    for(const view of [master,page])await expect(view.getByText('Кошка',{exact:true})).toBeVisible();
    const final=await gm.request('GET',path);
    expect(final.state.combatants).toHaveLength(2);
    expect(final.seq).toBe(current.seq+1);
    expect(JSON.stringify(final).includes('canonical_rules')).toBe(false);
    errors.forEach(check=>check());
  } finally {await context.close();}
});
