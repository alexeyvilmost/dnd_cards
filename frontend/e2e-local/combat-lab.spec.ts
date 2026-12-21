import {test, expect, signIn, copyPreset, hash, watchPageErrors} from './fixtures';

test('combat lab can replay a saved setup and recover the last attempt without changing the source sheet', async ({page, api, browser, local}) => {
  const clean = watchPageErrors(page);
  page.setDefaultTimeout(15000);
  await signIn(page, api);
  await page.addInitScript(() => {
    localStorage.setItem('site-settings', JSON.stringify({
      combatRollMode:'skip', enemyCombatRollMode:'skip', dice3d:false, audioEnabled:false,
    }));
  });
  const source = await copyPreset(api);
  const original = async () => hash(await api.request('GET', '/characters-v3/' + source.id));
  const before = await original();
  await page.goto('/combat-lab');
  await page.getByLabel('Персонаж', {exact:true}).selectOption(source.id);
  const button = (name:string) => page.getByRole('button', {name, exact:true});
  await button('Создать тестовую сцену').click();
  await expect(page).toHaveURL(url => url.pathname === '/combat-lab/' + source.id && !url.search);
  const scene = page.getByLabel('Конструктор сцены', {exact:true});
  const player = scene.getByRole('article').filter({hasText:source.name}).getByRole('spinbutton');
  await button('Начать сражение').click({timeout:15000});
  async function checkScene() {
    await expect(scene).toBeVisible();
    await expect(button('Повторить бой')).toBeEnabled();
  }
  async function setInitiative(value:string) {
    await player.fill(value);
    await button('Применить инициативу').click();
    await expect(button('Запомнить старт')).toBeEnabled();
    await expect(player).toHaveValue(value);
  }
  await checkScene();
  await setInitiative('91');
  await button('Запомнить старт').click();
  await button('Заменить старт').click();
  await expect(scene.getByText('Начало боя сохранено в этом браузере.')).toBeVisible();
  await setInitiative('96');
  await page.reload();
  await checkScene();
  await expect(player).toHaveValue('96');
  await button('Повторить бой').click();
  await button('Отмена').click();
  await expect(player).toHaveValue('96');
  for (const [command, value] of [['Повторить бой','91'],['Вернуть попытку','96']]) {
    await button(command).click();
    await expect(button('Отмена')).toBeVisible();
    await button(command).click();
    await expect(player).toHaveValue(value);
    await checkScene();
  }
  await page.reload();
  await checkScene();
  await expect(player).toHaveValue('96');
  const level = scene.getByLabel('Тестовый уровень', {exact:true});
  const initialLevel = await level.inputValue();
  const testLevel = initialLevel === '5' ? '11' : '5';
  await button('Уровень ' + testLevel).click();
  await button('Применить уровень').click();
  await expect(scene.getByRole('heading', {name:source.name + ' · уровень ' + testLevel})).toBeVisible();
  await scene.getByRole('combobox', {name:'к20',exact:true}).selectOption('20');
  await scene.getByRole('combobox', {name:'Другие кости',exact:true}).selectOption('max');
  await scene.getByRole('button', {name:'Закрыть', exact:true}).click();
  await expect(page.getByRole('button', {name:/к20 = 20/})).toBeVisible();
  await button('Рывок').click();
  await button('Сцена').click();
  await expect(button('Повторить действие')).toBeEnabled();
  await page.reload();
  await checkScene();
  await expect(level).toHaveValue(testLevel);
  await expect(scene.getByRole('combobox', {name:'к20',exact:true})).toHaveValue('');
  await button('Копия в аккаунте').click();
  await expect(scene.getByText('В аккаунте пока нет копии.')).toBeVisible();
  await expect(button('Загрузить')).toHaveCount(0);
  await button('Сохранить в аккаунте').click();
  await expect(scene.getByText(/Копия сохранена/)).toBeVisible();
  const second=await browser.newContext({baseURL:local.uiOrigin,serviceWorkers:'block'});
  try {
    await local.isolateBrowser(second);
    const another=await second.newPage();
    const check=watchPageErrors(another);
    await signIn(another,api);
    await another.addInitScript(()=>localStorage.setItem('site-settings',JSON.stringify({dice3d:false,audioEnabled:false})));
    await another.goto('/combat-lab');
    await another.getByLabel('Персонаж',{exact:true}).selectOption(source.id);
    const click=(name:string)=>another.getByRole('button',{name,exact:true}).click();
    await click('Копия в аккаунте');
    await expect(another.getByRole('button',{name:'Загрузить',exact:true})).toBeVisible();
    await expect(another.getByRole('button',{name:'Сохранить в аккаунте'})).toHaveCount(0);
    await click('Загрузить');
    await click('Заменить');
    await expect(another).toHaveURL(url=>url.pathname==='/combat-lab/'+source.id&&!url.search);
    const resumed=another.getByLabel('Конструктор сцены',{exact:true});
    const transferredLevel=resumed.getByLabel('Тестовый уровень',{exact:true});
    await expect(transferredLevel).toHaveValue(testLevel);
    await expect(another.getByRole('button',{name:'Вернуть попытку'})).toBeEnabled();
    await click('Повторить действие');
    await expect(resumed.getByRole('status')).toContainText('Рывок');
    await click('Повторить действие');
    await expect(another.getByRole('button',{name:'Отмена'})).toHaveCount(0);
    await click('Повторить бой');
    await click('Повторить бой');
    await expect(transferredLevel).toHaveValue(initialLevel);
    await another.reload();
    await expect(transferredLevel).toHaveValue(initialLevel);
    check();
  } finally {await second.close();}
  await button('Копия в аккаунте').click();
  await expect(level).toHaveValue(testLevel);
  await button('Повторить действие').click();
  await expect(scene.getByRole('status')).toContainText('Рывок');
  await button('Повторить действие').click();
  await expect(button('Отмена')).toHaveCount(0);
  await expect(button('Повторить действие')).toBeEnabled();
  await expect(scene.getByRole('alert')).toHaveCount(0);
  await button('Повторить бой').click();
  await button('Повторить бой').click();
  await expect(level).toHaveValue(initialLevel);
  await expect(button('Повторить действие')).toHaveCount(0);
  await scene.getByRole('button', {name:'Закрыть',exact:true}).click();
  await button('Показать журнал боя').click();
  const log = page.getByLabel('Журнал боя', {exact:true});
  const initiative = log.locator('details').filter({hasText:'Сумма броска'}).first();
  await initiative.locator('summary').click();
  await expect(initiative.getByText('Сумма броска', {exact:true})).toBeVisible();
  expect(await original()).toEqual(before);
  clean();
});
