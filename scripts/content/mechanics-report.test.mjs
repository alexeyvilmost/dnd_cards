import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { renderMechanicsReport } from './mechanics-report.mjs';

// Exercise the actual exported document with the frontend's existing DOM test dependency.
const { JSDOM, VirtualConsole } = createRequire(new URL('../../frontend/package.json', import.meta.url))('jsdom');
const source = { sha256: 'abc123', migrationBaseline: '20261216' };

function row(overrides = {}) {
  return {
    type: 'spells', id: 'one', name: 'Свет', cardNumber: 'M-12', level: 0,
    manualStatus: 'not_verified', manualLabel: 'Не проверено', limitations: [],
    narrative: false, technical: false, templateOnly: false, schema: 'passed',
    projection: 'passed', mode: 'active', hasIcon: true, issues: [], coverage: null,
    scenarios: [], ...overrides,
  };
}
const sample = [
  row(),
  row({
    id: 'two', name: 'Пёстрый шар', level: 1, cardNumber: 'M-15', manualStatus: 'partial',
    manualLabel: 'Частично', limitations: ['Не учтено укрытие'], issues: [{ code: 'missing_icon', message: 'Нет иконки' }],
    hasIcon: false, scenarios: [{ name: 'Попадание', status: 'passed' }, { name: 'Промах', status: 'failed' }],
    coverage: { scope: 'Проверка 2025', passed: 3, required: 4 },
  }),
  row({
    id: 'three', name: 'Перевязка', type: 'actions', level: null, cardNumber: 'A-7',
    scenarios: [{ name: 'Лечение', status: 'passed' }], schema: 'invalid', projection: 'failed',
  }),
  row({ id: 'four', name: 'Покой', type: 'effects', level: null, cardNumber: 'E-3', technical: true }),
  row({ id: 'five', name: 'Письмо', type: 'cards', level: null, cardNumber: 'C-8', narrative: true, templateOnly: true }),
];

function openReport(t, rows, origin = source) {
  const errors = [];
  const console = new VirtualConsole();
  console.on('jsdomError', (error) => errors.push(error));
  const html = renderMechanicsReport({ source: origin, rows });
  const dom = new JSDOM(html, { runScripts: 'dangerously', virtualConsole: console });
  const { window } = dom;
  const doc = window.document;
  const get = (id) => doc.getElementById(id);
  const change = (id, value) => {
    get(id).value = value;
    get(id).dispatchEvent(new window.Event(id === 'search' ? 'input' : 'change'));
  };
  const category = (name) => [...get('categories').children].find((button) => button.textContent.startsWith(name)).click();
  const names = () => [...doc.querySelectorAll('.entity strong')].map((el) => el.textContent);
  const expand = async () => {
    const entry = doc.querySelector('.entry');
    entry.querySelector('summary').click();
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    return entry.querySelector('.panel').textContent;
  };
  t.after(() => {
    window.close();
    assert.deepEqual(errors, []);
  });
  assert.deepEqual(errors, []);
  return { html, get, doc, window, change, category, names, expand };
}

test('distinguishes combat from payment-only coverage and labels a repaired snapshot', async t => {
  const {get, names, change, expand} = openReport(t, [
    row({name:'Луч', scenarios:[{scope:'combat',name:'Критическое попадание',status:'passed'}]}),
    row({id:'two',name:'Огонь',scenarios:[{scope:'payment',name:'Расход',status:'passed'}]}), sample[2],
  ], {...source,correction:{updated:8,reviewed:8}});
  assert.match(get('correction').textContent, /Репетиция.*8 из 8/);
  change('scenarios','combat');
  assert.deepEqual(names(), ['Луч']);
  assert.match(await expand(), /Применение в бою/);
  change('scenarios','no-combat');
  assert.deepEqual(names(), ['Огонь']);
  assert.match(get('results').textContent, /без боя/);
});

test('reports separate manual, structural, historical and executable evidence', async (t) => {
  const { get, change, expand, names } = openReport(t, sample);
  assert.equal(get('total').textContent, '5');
  assert.equal(get('flagged').textContent, '1');
  assert.equal(get('failed').textContent, '1');
  assert.equal(get('untested').textContent, '3');
  assert.equal(get('sha').textContent, source.sha256);
  assert.equal(get('baseline').textContent, source.migrationBaseline);
  change('level', '0');
  assert.deepEqual(names(), ['Свет']);
  assert.match(get('results').textContent, /Не проверено.*Корректна.*Нет тестов/);
  assert.match(await expand(), /исполняемых тестов в аудите нет/);
  change('level', '1');
  assert.match(get('results').textContent, /Частично.*1 из 2/);
  const panel = await expand();
  for (const phrase of ['Промах', 'Ошибка', 'Проверка 2025', '3 из 4', 'missing_icon', 'Не учтено укрытие', 'Отсутствует']) {
    assert.ok(panel.includes(phrase), phrase);
  }
});

test('combines filters, handles cantrips and switches categories without a stale spell level', (t) => {
  const { get, change, category, names } = openReport(t, sample);
  change('level', '0');
  category('Действия');
  assert.equal(get('level').value, '');
  assert.equal(get('level').disabled, true);
  assert.deepEqual(names(), ['Перевязка']);
  category('Все');
  change('manual', 'status-partial');
  change('search', ' ПЕСТРЫЙ   укрытие ');
  change('issues', 'code-missing_icon');
  change('scenarios', 'failed');
  assert.deepEqual(names(), ['Пёстрый шар']);
  change('scenarios', 'none');
  assert.equal(get('empty').hidden, false);
  get('reset').click();
  assert.equal(names().length, sample.length);
  assert.equal(get('reset').disabled, true);
  change('issues', 'limits');
  assert.deepEqual(names(), ['Пёстрый шар']);
  get('reset').click();
  change('search', 'c-8');
  assert.deepEqual(names(), ['Письмо']);
  assert.match(get('results').textContent, /Нарративное.*Только шаблон/);
  change('search', 'four');
  assert.deepEqual(names(), ['Покой']);
  assert.match(get('results').textContent, /Техническое/);
  change('search', '');
  change('scenarios', 'passed');
  assert.deepEqual(names(), ['Перевязка']);
  assert.match(get('results').textContent, /Есть ошибки.*Ошибка.*1 из 1/);
});

test('escapes arbitrary catalog values and emits deterministic offline HTML with no external assets', async (t) => {
  const hostile = '</ScRiPt><script>window.pwned=1</script><img src="bad"><b>&"\u2028\u2029';
  const rows = [row({
    id: hostile, name: hostile, manualLabel: hostile, manualStatus: hostile, cardNumber: hostile,
    limitations: [hostile], issues: [{ code: hostile, message: hostile }],
    coverage: { scope: hostile, passed: 1, required: 2 },
    scenarios: [{ name: hostile, status: 'failed' }],
  })];
  const origin = { sha256: hostile, migrationBaseline: hostile };
  const { html, get, doc, window, names, expand } = openReport(t, rows, origin);
  assert.equal(html, renderMechanicsReport({ source: origin, rows }));
  assert.ok(!html.includes(hostile));
  assert.equal(get('sha').textContent, hostile);
  assert.deepEqual(names(), [hostile]);
  assert.ok((await expand()).includes(hostile));
  assert.equal(window.pwned, undefined);
  assert.equal(doc.querySelectorAll('script').length, 2);
  assert.equal(doc.querySelector('[src],[href],[title],iframe,object,img'), null);
  assert.doesNotMatch(html, /https?:\/\/|\bfetch\(|@import|\burl\(/i);
});

test('bounds the number of rendered entries and resets pagination on filtering', (t) => {
  const rows = Array.from({ length: 205 }, (_, i) => row({ id: String(i), name: 'Запись ' + (205 - i) }));
  const { get, names, change } = openReport(t, rows);
  assert.equal(names().length, 50);
  assert.equal(names()[0], 'Запись 1');
  assert.equal(rows[0].name, 'Запись 205');
  get('next').click();
  assert.equal(names()[0], 'Запись 51');
  get('prev').click();
  assert.equal(get('prev').disabled, true);
  for (let n = 0; n < 4; n++) get('next').click();
  assert.equal(names().length, 5);
  assert.equal(get('next').disabled, true);
  change('search', '205');
  assert.deepEqual(names(), ['Запись 205']);
  assert.equal(get('pager').hidden, true);
});

test('shows an explicit empty snapshot instead of a failed search', (t) => {
  const { get, names } = openReport(t, []);
  assert.equal(get('empty').hidden, false);
  assert.match(get('empty').textContent, /снимке нет записей/);
  assert.equal(get('pager').hidden, true);
  assert.deepEqual(names(), []);
});
