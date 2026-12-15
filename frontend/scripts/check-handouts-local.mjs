// Live acceptance against the local site and PostgreSQL, without mocked routes.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const origin=process.env.HANDOUT_SITE||'http://127.0.0.1:3001';
if(!['localhost','127.0.0.1'].includes(new URL(origin).hostname))throw new Error('Local acceptance only');
const out=fileURLToPath(new URL('../../output/handouts-acceptance/',import.meta.url));await mkdir(out,{recursive:true});
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined)});
const page=await browser.newPage({viewport:{width:1440,height:1100},acceptDownloads:true});
const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>void d.accept());
const username=`handout_${randomUUID().slice(0,8)}`,password=randomUUID();
const reg=await page.request.post(`${origin}/api/auth/register`,{data:{username,password,email:`${username}@example.test`,display_name:'Проверка раздаток'}});
assert.equal(reg.status(),201,await reg.text());
const auth=await page.request.post(`${origin}/api/auth/login`,{data:{username,password}});assert.equal(auth.status(),200);
const session=await auth.json();
await page.addInitScript(({token,user})=>{localStorage.setItem('auth_token',token);localStorage.setItem('user',JSON.stringify(user));},session);
const created=[];
try{
  await page.goto(`${origin}/handouts/new`);
  await page.getByLabel('Название в библиотеке',{exact:true}).fill('Проверка печати');
  await page.getByRole('button',{name:'Лицевая сторона',exact:true}).click();
  await page.getByLabel('Верхняя подпись лица',{exact:true}).fill('**Памятка игрока**');
  await page.getByLabel('Подпись под нижней линией',{exact:true}).fill('Моя памятка');
  await page.getByLabel('Метка размера внизу',{exact:true}).fill('I');
  const body=page.getByLabel('Текст блока 1',{exact:true});
  await body.fill('**Сила** *магии* __защищает__\n[fire]Огонь[/fire] :fire: 2к6\n[[Эффект|effect:condition-prone]]');
  const face=page.locator('[data-handout-side=front]');
  assert.equal(await face.getByText('Памятка игрока',{exact:true}).evaluate(el=>getComputedStyle(el).fontWeight),'700');
  assert.equal(await face.getByText('магии',{exact:true}).evaluate(el=>getComputedStyle(el).fontStyle),'italic');
  assert.ok((await face.getByText('защищает',{exact:true}).evaluate(el=>getComputedStyle(el).textDecorationLine)).includes('underline'));
  assert.equal(await page.locator('[data-handout-side=front] img').count(),1);
  await page.getByRole('button',{name:'Рубашка',exact:true}).click();
  await page.getByLabel('Тип / верхняя подпись рубашки',{exact:true}).fill('Мой тип');
  await page.getByLabel('Название на рубашке',{exact:true}).fill('Моя способность');
  await page.getByLabel('Нижняя подпись рубашки',{exact:true}).fill('Мой стол');
  await page.getByLabel('Адрес изображения',{exact:true}).fill('/icons/resources/action.png');
  await page.getByRole('button',{name:'Сохранить раздатку',exact:true}).click();
  await page.waitForURL(/\/handouts\/[\da-f-]{36}$/);
  const id=new URL(page.url()).pathname.split('/').at(-1);created.push(id);
  await page.reload();await page.getByLabel('Название в библиотеке',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('Название в библиотеке',{exact:true}).inputValue(),'Проверка печати');
  assert.equal(await page.locator('[data-handout-side=back] .handout-card__footer').textContent(),'Мой стол');
  assert.equal(await page.locator('[data-handout-side=front] .handout-card__folio').textContent(),'Моя памяткаI');
  assert.ok(!(await page.locator('[data-handout-side=front]').textContent()).includes('Моя способность'));
  await page.getByRole('button',{name:'Лицевая сторона',exact:true}).click();
  await body.fill('Несохранённый черновик');await page.reload();
  await page.getByRole('button',{name:'Восстановить черновик'}).click();await page.getByRole('button',{name:'Лицевая сторона',exact:true}).click();assert.equal(await body.inputValue(),'Несохранённый черновик');
  await body.fill('**Сила** *магии* __защищает__\n[fire]Огонь[/fire] :fire: 2к6');
  await page.getByRole('button',{name:'Сохранить раздатку',exact:true}).click();await page.getByRole('status').filter({hasText:'Сохранено в библиотеке'}).waitFor();
  await page.screenshot({path:resolve(out,'builder.png'),fullPage:true});
  const reflow=[];
  for(const width of [320,768,1440]){
    await page.setViewportSize({width,height:1000});
    const measured=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));reflow.push(measured);assert.ok(measured.scroll<=width+1,JSON.stringify(measured));
  }
  await page.setViewportSize({width:1440,height:1100});
  await page.getByRole('button',{name:'Печать и экспорт',exact:true}).click();
  await page.getByLabel('Сдвиг оборота по X, мм',{exact:true}).fill('0.5');
  const download=page.waitForEvent('download',{timeout:90000});await page.getByRole('button',{name:'Скачать PDF для печати'}).click();
  await (await download).saveAs(resolve(out,'acceptance-duplex.pdf'));
  for(const width of [320,768,1440]){
    await page.setViewportSize({width,height:1000});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Print view must reflow');
  }
  await page.setViewportSize({width:1440,height:1100});
  await page.screenshot({path:resolve(out,'print.png'),fullPage:true});
  await page.getByRole('button',{name:'Лицевая сторона',exact:true}).click();
  await page.getByRole('button',{name:'На оборот',exact:true}).click();
  await page.getByRole('button',{name:'Основное',exact:true}).click();
  assert.equal(await page.getByLabel('Формат',{exact:true}).inputValue(),'L');
  await page.getByRole('button',{name:'Рубашка',exact:true}).click();
  await page.getByLabel('Подпись продолжения на рубашке',{exact:true}).fill('Продолжение правил');
  await page.getByLabel('Поле для заметок на обороте',{exact:true}).fill('Применено: ____');
  assert.ok((await page.locator('[data-handout-side=back] .handout-card__continuation').textContent()).includes('Сила'));
  await page.getByRole('button',{name:'На лицо',exact:true}).click();
  await page.getByRole('button',{name:'Основное',exact:true}).click();
  await page.getByLabel('Формат',{exact:true}).selectOption('S');
  await page.getByRole('button',{name:'Лицевая сторона',exact:true}).click();
  await body.fill('Очень длинное правило. '.repeat(600));
  await page.getByRole('alert').filter({hasText:'Текст не помещается'}).waitFor();
  await page.getByRole('button',{name:'Печать и экспорт',exact:true}).click();
  await page.getByRole('button',{name:'Скачать PDF для печати'}).click();
  await page.getByRole('alert').filter({hasText:'текст не помещается'}).waitFor();
  for(const [kind,q] of [['actions','Астральный рывок'],['effects','Стальной страж'],['spells','Ареал надежды']]){
    const response=await page.request.get(`${origin}/api/${kind}`,{params:{search:q,limit:10}});assert.equal(response.status(),200);
    const data=await response.json();
    const entity=data[kind][0]||(await (await page.request.get(`${origin}/api/${kind}`,{params:{limit:1}})).json())[kind][0];assert.ok(entity,`Missing ${kind} source`);
    await page.goto(`${origin}/entity/${kind}/${entity.id}`);await page.getByRole('link',{name:'В раздатку',exact:true}).click();
    await page.getByLabel('Название в библиотеке',{exact:true}).waitFor();
    assert.equal(await page.getByLabel('Название в библиотеке',{exact:true}).inputValue(),entity.name);
    const full=await (await page.request.get(`${origin}/api/${kind}/${entity.id}`)).json();
    await page.getByRole('button',{name:'Источник',exact:true}).click();
    assert.ok((await page.locator('.h-editor').textContent()).includes('Исходная сущность')||(await page.locator('.h-editor').textContent()).includes('Раздатка хранит копию текста'));
    await page.getByRole('button',{name:'Лицевая сторона',exact:true}).click();
    const imported=await page.locator('textarea').evaluateAll(nodes=>nodes.map(node=>node.value));assert.ok(imported.includes(full.description),'Source description lost');
  }
  await page.getByRole('button',{name:'Основное',exact:true}).click();
  await page.getByRole('button',{name:'Создать из сущности',exact:true}).click();
  await page.getByRole('dialog',{name:'Создать раздатку из сущности'}).waitFor();
  await page.locator('.h-source-picker .cs-action-tile,.h-source-picker .sheet-item-row').first().waitFor();
  await page.screenshot({path:resolve(out,'source-picker.png')});
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('dialog',{name:'Создать раздатку из сущности'}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Создать из сущности',exact:true}).evaluate(el=>el===document.activeElement),true);
  await page.goto(`${origin}/handouts`);await page.getByRole('heading',{name:'Проверка печати',exact:true}).waitFor();
  await page.getByRole('checkbox',{name:/^В печать:/}).first().check();await page.getByRole('button',{name:/Печать выбранных/}).click();
  await page.getByRole('button',{name:'Скачать PDF для печати'}).waitFor();
  assert.deepEqual(errors,[]);
  await writeFile(resolve(out,'result.json'),JSON.stringify({checks:['all editable labels','canonical formatting and icons','server save and reload','local draft recovery','duplex PDF','overflow export blocked','three source entity kinds','library selection'],reflow,errors},null,2));
  console.log('Handout live acceptance passed',JSON.stringify({reflow,errors}));
}catch(cause){await page.screenshot({path:resolve(out,'failure.png'),fullPage:true});throw cause;}finally{
  for(const id of created)await page.request.delete(`${origin}/api/handouts/${id}`,{headers:{Authorization:`Bearer ${session.token}`}});
  await browser.close();
}
