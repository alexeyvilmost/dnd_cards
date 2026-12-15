import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

// Two different intrinsic image ratios: neither may change the print frame.
const illustration = (w: number, h: number) => `data:image/svg+xml;base64,${Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="white"/><circle cx="${w / 2}" cy="${h / 2}" r="${w / 3}" fill="gold"/></svg>`,
).toString('base64')}`;

for (const extendedFirst of [false, true]) {
  test(`PDF preserves both card formats when ${extendedFirst ? 'extended' : 'regular'} is captured first`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('auth_token', 'local-export-fixture'));
    await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: new URL(route.request().url()).pathname === '/api/auth/profile'
      ? { id: 'export-user', username: 'export', is_admin: true }
      : { cards: [], effects: [], actions: [], tags: [], cues: [], bindings: [] } }));
    const cards = [
      { id: 'export-regular', name: 'Круглый символ', rarity: 'common', is_extended: false, image_url: illustration(240, 240), description: 'Короткое описание.', properties: [] },
      { id: 'export-extended', name: 'Длинный посох', rarity: 'artifact', is_extended: true, image_url: illustration(160, 240), description: 'Вы и ваши союзники получаете помощь.\n\nЛечение усиливается.\n\nПосох можно использовать для спасения союзника.', properties: ['versatile'], text_font_size: 11 },
    ];
    await page.route(url => url.pathname === '/api/cards', route => route.fulfill({ json: { cards, total: 2, page: 1, limit: 50 } }));
    await page.goto('/export');
    const ordered = extendedFirst ? [...cards].reverse() : cards;
    for (const card of ordered) await page.getByRole('heading', { name: card.name, exact: true }).click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Экспорт PDF', exact: true }).press('Enter');
    const download = await downloadPromise;
    const bytes = await readFile((await download.path())!);
    // jsPDF compresses pixels, but image dictionary dimensions remain readable.
    const images = [...bytes.toString('latin1').matchAll(/\/Subtype \/Image\s+\/Width (\d+)\s+\/Height (\d+)/g)]
      .map(match => [Number(match[1]), Number(match[2])]);
    expect(images).toContainEqual([990, 1400]);
    expect(images).toContainEqual([1980, 1400]);
    expect(images.every(([width, height]) => [990, 1980].includes(width) && height === 1400)).toBe(true);
    await expect(page.getByRole('button', { name: 'Экспорт PDF', exact: true })).toBeEnabled();
  });
}
