import { randomUUID } from 'node:crypto';
import { test, expect, signIn, watchPageErrors } from './fixtures';

test('campaigns identity, private session notes, guest visibility and revocation', async ({page, api, local, browser}) => {
  const checkErrors = watchPageErrors(page);
  const campaign = 'Побережье ' + randomUUID().slice(0, 8);
  const dialog = page.getByRole('dialog');
  const button = (name: string) => page.getByRole('button', {name, exact:true});
  await signIn(page, api);
  await page.goto('/campaigns');
  await expect(page.locator('html')).toHaveAttribute('data-campaigns','1');
  await button('Создать кампанию').click();
  await dialog.getByLabel('Название').fill(campaign);
  await dialog.getByRole('button',{name:'Создать кампанию'}).click();
  await button('Новая сессия').click();
  await dialog.getByLabel('Название').fill('Ночной дозор');
  await dialog.getByRole('button',{name:'Создать',exact:true}).click();
  const notes = 'Тайник за камином';
  const shared = 'Смотритель зажигает фонарь';
  await page.getByLabel(/Вступление и итоги игры/).fill(shared);
  await page.getByLabel('Заметки мастера').fill(notes);
  await button('Настройки файла').click();
  const hidden = dialog.getByLabel('Скрытый файл');
  await expect(hidden).toBeChecked();
  await hidden.uncheck();
  await dialog.getByRole('button',{name:'Готово'}).click();
  await button('Сохранить').click();
  await expect(button('Сохранить')).toHaveCount(0);
  await page.reload();
  await expect(page.getByText(notes,{exact:true})).toBeVisible();
  await button('Показать игрокам').click();
  await dialog.getByRole('button',{name:'Создать ссылку'}).click();
  const link = new URL(await dialog.locator('input[readonly]').inputValue());
  expect(link.origin).toBe(local.uiOrigin);
  expect(link.pathname).toBe('/campaigns/share');
  expect(link.search).toBe('');
  const guest = await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
  try {
    await local.isolateBrowser(guest);
    const viewer = await guest.newPage();
    const leaked: boolean[] = [];
    viewer.on('request', request => leaked.push(request.url().includes(link.hash.slice(1))));
    // Keep the ephemeral invite out of navigation error messages and test reports.
    await viewer.goto(link.origin + '/');
    await viewer.evaluate(secret => location.assign('/campaigns/share' + secret), link.hash);
    await expect(viewer.getByText(shared,{exact:true})).toBeVisible();
    await expect(viewer.getByText(notes,{exact:true})).toHaveCount(0);
    await expect(viewer.getByRole('button',{name:'Настройки файла'})).toHaveCount(0);
    await dialog.getByRole('button',{name:'Отозвать ссылки файла'}).click();
    await expect(dialog.getByText('Все ссылки на этот файл отозваны.')).toBeVisible();
    await viewer.reload();
    await expect(viewer.getByRole('heading',{name:'Кампания недоступна'})).toBeVisible();
    await expect(viewer.getByText(shared,{exact:true})).toHaveCount(0);
    expect(leaked.some(Boolean)).toBe(false);
    checkErrors();
  } finally { await guest.close(); }
});
