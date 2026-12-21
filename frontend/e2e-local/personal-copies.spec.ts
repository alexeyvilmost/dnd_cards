import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { test, expect, signIn, copyPreset, watchPageErrors } from './fixtures';

test('copies library filters and sheet layout between profiles on explicit request', async ({page, browser, local, api}) => {
  const other = await browser.newContext({baseURL: local.uiOrigin, viewport:{width:390,height:844},serviceWorkers:'block'});
  try {
    await local.isolateBrowser(other);
    await other.addInitScript(() => localStorage.setItem('boh:mobile-suggestion-dismissed','1'));
    const phone = await other.newPage();
    const errors = [watchPageErrors(page),watchPageErrors(phone)];
    const tap = (p:Page, name:string) => p.getByRole('button',{name, exact:true}).click();
    const filter = 'Выбор ' + randomUUID().slice(0,8);
    const hero = await copyPreset(api, 'swordsman');
    for (const p of [page,phone]) {
      await signIn(p,api);
      await p.goto('/library?type=spells');
      await tap(p,'Сохранённые фильтры');
      if (p === page) {
        await p.getByLabel('Название фильтра').fill(filter);
        await p.getByRole('dialog').getByRole('button',{name:'Сохранить',exact:true}).click();
        await expect(p.getByRole('link',{name:new RegExp(filter)})).toBeVisible();
      } else {
        await expect(p.getByRole('link',{name:new RegExp(filter)})).toHaveCount(0);
      }
      await tap(p,'Копия в аккаунте');
      if (p === page) {
        await tap(p,'Сохранить в аккаунте');
        await expect(p.getByText(/Копия сохранена/)).toBeVisible();
      } else {
        await tap(p,'Загрузить');
        await tap(p,'Заменить');
        await expect(p.getByRole('link',{name:new RegExp(filter)})).toBeVisible();
        await tap(p,'Удалить копию из аккаунта');
        await tap(p,'Удалить копию');
        await expect(p.getByText(/Копия удалена из аккаунта/)).toBeVisible();
        await p.reload();
        await tap(p,'Сохранённые фильтры');
        await expect(p.getByRole('link',{name:new RegExp(filter)})).toBeVisible();
      }
    }
    await phone.setViewportSize({width:1366,height:900});
    for (const p of [page,phone]) {
      await p.goto('/characters-v3/'+hero.id);
      await tap(p,'Расположение блоков');
      const first = p.locator('.sheet-layout-lists section').first().locator('li').first();
      await expect(first).toContainText('Показатели');
      if (p === page) {
        await tap(p,'Опустить «Показатели»');
        await expect(first).toContainText('Действия и магия');
        await tap(p,'Копия в аккаунте');
        await tap(p,'Сохранить в аккаунте');
        await expect(p.getByText(/Копия сохранена/)).toBeVisible();
      } else {
        await tap(p,'Копия в аккаунте'); await tap(p,'Загрузить'); await tap(p,'Заменить');
        // Confirming starts a revision-checked download. The dialog closes
        // only after the returned layout has been saved on this device.
        await expect(p.getByRole('dialog',{name:'Расположение блоков'})).toBeHidden();
        await tap(p,'Расположение блоков');
        await expect(first).toContainText('Действия и магия');
        await p.reload();
        await tap(p,'Расположение блоков');
        await expect(first).toContainText('Действия и магия');
      }
    }
    errors.forEach(check => check());
  } finally {await other.close();}
});

test('one map invite applies its own fog and blocks full-size tiles', async ({page, browser, local, api}) => {
  await signIn(page,api);
  await page.goto('/campaigns');
  const dialog = page.getByRole('dialog');
  const click = (name:string) => page.getByRole('button',{name, exact:true}).click();
  await click('Создать кампанию');
  await dialog.getByLabel('Название').fill('Север ' + randomUUID().slice(0, 8));
  await dialog.getByRole('button',{name:'Создать кампанию'}).click();
  await click('Загрузить карту');
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 240;
    const c = canvas.getContext('2d')!;
    c.fillStyle = '#ff0000'; c.fillRect(0,0,240,240);
    return canvas.toDataURL().split(',')[1];
  });
  await dialog.getByRole('combobox',{name:'Тип',exact:true}).selectOption('map');
  await dialog.locator('input[type=file]').setInputFiles({name:'north.png',mimeType:'image/png',buffer:Buffer.from(image,'base64')});
  await dialog.getByRole('button',{name:'Загрузить',exact:true}).click();
  await click('Поделиться файлом');
  await dialog.getByRole('combobox',{name:'Видимость по ссылке'}).selectOption({index:1});
  await expect(dialog.getByRole('button',{name:'Создать ссылку'})).toBeDisabled();
  await click('Клетка 1, 1');
  await click('Создать ссылку');
  const fragment = new URL(await dialog.locator('input[readonly]').inputValue()).hash;
  const other = await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
  try {
    await local.isolateBrowser(other);
    const guest = await other.newPage();
    await guest.goto(local.uiOrigin+'/');
    await guest.evaluate(hash => location.assign('/campaigns/share'+hash), fragment);
    const map = guest.locator('.campaign-map-overview');
    await expect(map).toBeVisible();
    await expect(guest.locator('.campaign-map-tile')).toHaveCount(0);
    const pixels = await map.evaluate(async (el:HTMLImageElement) => {
      await el.decode();
      const canvas = document.createElement('canvas');canvas.width=canvas.height=240;
      const c=canvas.getContext('2d')!; c.drawImage(el,0,0);
      return [c.getImageData(5,5,1,1).data[0],c.getImageData(55,55,1,1).data[0]];
    });
    expect(pixels[0]).toBeLessThan(50); expect(pixels[1]).toBeGreaterThan(200);
  } finally { await other.close(); }
});
