import path from 'node:path';
import { test, expect, signIn } from './fixtures';

test('spell creation explains a missing description before sending a request', async ({ page, api, local }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, api);
  await page.goto('/spell-creator');
  await page.getByPlaceholder('Огненный снаряд', { exact: true }).fill('Проверка описания');
  let creates = 0;
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/spells') creates++;
  });
  await page.getByRole('button', { name: 'Создать заклинание', exact: true }).click();
  await expect(page.getByText('Добавьте описание заклинания перед сохранением.')).toBeVisible();
  await expect(page.getByPlaceholder('Что делает заклинание. **жирный** для выделения.')).toBeVisible();
  await page.getByText('Добавьте описание заклинания перед сохранением.').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(local.output, 'spell-description-after.png') });
  expect(creates).toBe(0);
});
