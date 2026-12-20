import { randomUUID } from 'node:crypto';
import { test, expect, connectAPI, copyPreset, signIn, watchPageErrors } from './fixtures';

test('shared board keeps two players in sync and revokes a delegated creature', async ({ browser, page, local, api }) => {
  const left = await connectAPI(local, 'peer');
  const right = await connectAPI(local, 'admin');
  const options = { baseURL: local.uiOrigin, serviceWorkers: 'block' as const };
  const a = await browser.newContext(options);
  const b = await browser.newContext(options);
  try {
    await local.isolateBrowser(a);
    await local.isolateBrowser(b);
    const one = await a.newPage(), two = await b.newPage();
    const errors = [page, one, two].map(watchPageErrors);
    const room = await api.request('POST', '/encounters/create', { creation_id: randomUUID(), name: 'Проверка общей доски' }, 201);
    const path = '/encounters/' + room.id;
    const { token } = await api.request('POST', path + '/invite', {});
    await left.request('POST', path + '/join', { invite_token: token });
    await right.request('POST', path + '/join', { invite_token: token });
    const hero = await copyPreset(left, 'line');
    await left.request('POST', path + '/commands', {
      expected_seq: 0, command_id: randomUUID(), add: [{ actorId: 'player', characterId: hero.id }],
    });
    await api.request('POST', path + '/commands', {
      expected_seq: 1, command_id: randomUUID(),
      add: [{ actorId: 'spirit', name: 'Дух леса', hp: 83, maxHp: 83, ac: 14 }],
    });
    await Promise.all([signIn(page, api), signIn(one, left), signIn(two, right)]);
    await Promise.all([page, one, two].map(async view => {
      await view.goto('/encounter/' + room.id);
      await expect(view.getByText('Дух леса', { exact: true })).toBeVisible();
    }));
    await expect(one.getByRole('button', { name: /Следующий ход/ })).toHaveCount(0);
    await expect(two.getByRole('button', { name: 'Урон' })).toHaveCount(0);
    await page.getByLabel('Управление существом «Дух леса»').selectOption(left.auth.user.id);
    await expect(one.getByText('Под вашим управлением')).toBeVisible();
    await one.getByPlaceholder('кол-во').last().fill('5');
    await one.getByRole('button', { name: 'Урон' }).last().click();
    for (const view of [page, one, two]) await expect(view.getByText('78/83', { exact: true })).toBeVisible();
    await two.reload();
    await expect(two.getByText('78/83', { exact: true })).toBeVisible();
    await two.getByRole('button', { name: /Журнал боя/ }).click();
    await expect(two.getByText(/Урон 5 → Дух леса/)).toHaveCount(1);
    const sheet = await a.newPage();
    errors.push(watchPageErrors(sheet));
    await signIn(sheet, left);
    await sheet.addInitScript(() => localStorage.setItem('site-settings', JSON.stringify({ dice3d: false, diceDialog: true, audioEnabled: false })));
    const pending = {
      id: randomUUID(), sourceName: 'Кастер', actionName: 'Проверка спасброска', ability: 'dex', dc: 99,
      onFail: { hpDelta: -2, tempDelta: 0, damageType: 'force' }, onSuccess: { hpDelta: 0, tempDelta: 0 },
    };
    const before = await left.request('GET', '/characters-v3/' + hero.id);
    const current = await api.request('GET', path);
    await api.request('POST', path + '/commands', {
      expected_seq: current.seq, command_id: randomUUID(), patches: [{ actor_id: 'player', set: { pendingSaves: [pending] } }],
    });
    await sheet.goto('/characters-v3/' + hero.id);
    await sheet.getByRole('button', { name: 'Отмена', exact: true }).click();
    await expect(sheet.getByText(/Спасбросок отложен/)).toBeVisible();
    expect((await left.request('GET', path)).seq).toBe(current.seq + 1);
    await sheet.getByRole('button', { name: 'Вернуться к решению' }).click();
    await expect(sheet.getByRole('button', { name: 'Автобросок', exact: true })).toBeVisible();
    await api.request('POST', path + '/commands', {
      expected_seq: current.seq + 1, command_id: randomUUID(), patches: [{ actor_id: 'player', set: { temp: 1 } }],
    });
    await expect(one.getByText(/\(\+1\)/)).toBeVisible();
    await expect(sheet.locator('.cs-hp-tmp')).toHaveText('+1');
    const confirm = sheet.waitForResponse(r => r.url().endsWith(path + '/commands') && r.request().method() === 'POST');
    await sheet.getByRole('button', { name: 'Автобросок', exact: true }).click();
    expect((await confirm).status()).toBe(200);
    const after = await left.request('GET', '/characters-v3/' + hero.id);
    expect(after.current_hp).toBe(Math.max(0, before.current_hp - 2));
    expect(after.turn_state.temp_hp).toBe(1);
    await expect(two.getByText(/спасбросок.*провал/)).toHaveCount(1);
    // This sheet edit carries HP, resources and a private turn state in a
    // single versioned room command. No preliminary PATCH may spend resources.
    const patches: string[] = [];
    sheet.on('request', r => {
      if (r.method() === 'PATCH' && r.url().endsWith('/characters-v3/' + hero.id + '/runtime')) patches.push('PATCH');
    });
    await sheet.locator('.cs-hp-btn').click();
    const hp = sheet.getByRole('dialog', { name: 'Управление хитами' });
    // Let the GM land damage between the sheet's preflight and its write.
    // The following request is still handled by the real HTTP controller.
    await sheet.route('**/api' + path + '/commands', async route => {
      await api.request('POST', path + '/commands', {
        expected_seq: route.request().postDataJSON().expected_seq, command_id: randomUUID(),
        patches: [{ actor_id: 'player', set: { hp: after.current_hp - 1 } }],
      });
      await route.continue();
    }, { times: 1 });
    const lost = sheet.waitForResponse(r => r.url().endsWith(path + '/commands') && r.request().method() === 'POST');
    await hp.getByRole('button', { name: 'Лечение', exact: true }).click();
    expect((await lost).status()).toBe(409);
    await expect(hp.getByRole('alert')).toContainText('Правка отклонена');
    await expect(sheet.locator('.cs-hp-cur')).toHaveText(String(after.current_hp - 1));
    const damaged = await left.request('GET', '/characters-v3/' + hero.id);
    expect(damaged.runtime_revision).toBe(after.runtime_revision + 1);
    expect(damaged.resources).toEqual(after.resources);
    const healed = sheet.waitForResponse(r => r.url().endsWith(path + '/commands') && r.request().method() === 'POST');
    await hp.getByRole('button', { name: 'Лечение', exact: true }).click();
    const response = await healed;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON().sheet.patch.expected_runtime_revision).toBe(damaged.runtime_revision);
    const final = await left.request('GET', '/characters-v3/' + hero.id);
    expect(final.current_hp).toBe(before.current_hp);
    expect(final.runtime_revision).toBe(damaged.runtime_revision + 1);
    expect(patches).toHaveLength(0);
    await expect(two.getByText(`${final.current_hp}/${final.max_hp} (+1)`, { exact: true })).toBeVisible();
    await sheet.close();
    await page.getByText(/Игроки · 2/).click();
    await page.getByRole('button', { name: 'Отозвать доступ' }).first().click();
    await page.getByRole('button', { name: 'Подтвердить отзыв доступа' }).click();
    await expect(one.getByText(/Нет доступа к этому бою/i)).toBeVisible();
    await expect(one.getByText('Дух леса')).toHaveCount(0);
    await left.request('POST', path + '/join', { invite_token: token }, 403);
    await expect(two.getByText(hero.name, { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('Управление существом «Дух леса»')).toHaveValue('');
    await page.getByRole('button', { name: /Следующий ход/ }).click();
    await expect(two.getByText('Раунд 2', { exact: true })).toBeVisible();
    expect((await left.request('GET', '/characters-v3/' + hero.id)).current_encounter_id ?? null).toBeNull();
    errors.forEach(check => check());
  } finally {
    await a.close();
    await b.close();
  }
});
