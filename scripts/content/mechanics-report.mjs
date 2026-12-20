// This function runs in the exported document. Keep it independent of Node and the filesystem.
function showMatrix() {
  const byId = (id) => document.getElementById(id);
  const { source, rows } = JSON.parse(byId('catalog').textContent);
  const categories = new Map([
    ['spells', 'Заклинания'], ['actions', 'Действия'], ['effects', 'Эффекты'], ['cards', 'Предметы'],
  ]);
  const modes = new Map([['active', 'Активный'], ['passive', 'Пассивный'], ['triggered', 'По событию'],
    ['reaction', 'Реакция'], ['rest_decision', 'Выбор на отдыхе']]);
  const schema = {
    passed: ['Корректна', 'ok'], invalid: ['Есть ошибки', 'bad'], empty: ['Нет данных', 'muted'],
  };
  const projection = {
    passed: ['Пройдена', 'ok'], failed: ['Ошибка', 'bad'], not_applicable: ['Неприменима', 'muted'],
  };
  const pageSize = 50;
  const results = byId('results');
  const search = byId('search');
  const level = byId('level');
  const manual = byId('manual');
  const issues = byId('issues');
  const scenarios = byId('scenarios');
  const filters = [level, manual, issues, scenarios];
  const normalize = (value) => value.toLocaleLowerCase('ru').replaceAll('ё', 'е');
  const compare = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' }).compare;
  const levelName = (n) => n === 0 ? 'Заговор' : n + '-й круг';
  const flags = (r) => [
    r.narrative && 'Нарративное', r.technical && 'Техническое', r.templateOnly && 'Только шаблон',
  ].filter(Boolean);

  function node(tag, text, className) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function option(select, value, label) {
    const el = node('option', label);
    el.value = value;
    select.append(el);
  }

  byId('sha').textContent = source.sha256 || 'Нет данных';
  byId('baseline').textContent = source.migrationBaseline || 'Нет данных';
  if (source.correction) {
    const note = byId('correction');
    note.textContent = 'Репетиция на копии базы. Исправлено заклинаний — ' + source.correction.updated
      + ' из ' + source.correction.reviewed + '.';
    note.hidden = false;
  }
  const data = rows.map((row) => {
    const failed = row.scenarios.filter((item) => item.status === 'failed').length;
    const test = !row.scenarios.length ? 'none' : failed ? 'failed' : 'passed';
    const index = normalize([
      row.name, row.id, row.cardNumber, ...flags(row), row.manualLabel, row.manualStatus,
      ...row.limitations, ...row.issues.flatMap((item) => [item.message, item.code]),
      ...row.scenarios.map((item) => item.name),
    ].join(' '));
    const combat = row.scenarios.some(item => item.scope === 'combat');
    return { row, test, failed, index, combat };
  }).sort((a, b) => compare(a.row.name, b.row.name) || compare(a.row.cardNumber, b.row.cardNumber));

  const levels = new Set();
  const statuses = new Map();
  const codes = new Set();
  for (const r of rows) {
    if (r.type === 'spells' && r.level != null) levels.add(r.level);
    statuses.set(r.manualStatus, r.manualLabel || r.manualStatus || 'Не указан');
    for (const issue of r.issues) codes.add(issue.code);
  }
  for (const n of [...levels].sort((a, b) => a - b)) option(level, String(n), n === 0 ? 'Заговоры' : levelName(n));
  for (const [status, label] of [...statuses].sort((a, b) => compare(a[1], b[1]))) option(manual, 'status-' + status, label);
  const labels = new Map(Object.entries({
    projection_failed: 'Не удалось подготовить действие', invalid_schema: 'Ошибка схемы',
    invalid_mechanics: 'Неверный формат механики', empty_mechanics: 'Нет механики',
    duplicate_effect: 'Возможный дубль эффекта', unknown_resource: 'Ресурс не найден',
    unknown_pool: 'Неизвестный запас зарядов', invalid_recovery: 'Ошибка восстановления',
    missing_recovery: 'Нет срока восстановления', recovery_mismatch: 'Разные сроки восстановления',
    invalid_uses: 'Неверное количество зарядов', action_wrapper: 'Эффект только выдаёт действие',
    missing_icon: 'Нет иконки', payment_failed: 'Ошибка списания', rest_failed: 'Ошибка отдыха',
    combat_scenario_failed: 'Ошибка в бою',
    unknown_status: 'Статус не распознан', invalid_coverage: 'Неполные данные о тестах',
    formula_review: 'Ошибка вычисления формулы',
  }));
  for (const code of [...codes].sort(compare)) option(issues, 'code-' + code, labels.get(code) || code);

  byId('total').textContent = rows.length;
  byId('flagged').textContent = rows.filter((r) => r.issues.length).length;
  byId('failed').textContent = data.filter((item) => item.failed).length;
  byId('untested').textContent = data.filter((item) => item.test === 'none').length;

  let page = 0;
  let category = '';
  let filtered = [];
  const tabs = new Map();
  for (const [type, name] of [['', 'Все'], ...categories]) {
    const button = node('button', name);
    const count = node('span');
    button.append(count);
    button.onclick = () => {
      category = type;
      if (type !== 'spells') level.value = '';
      update();
    };
    tabs.set(type, { button, count });
    byId('categories').append(button);
  }

  function matchesIssues(row) {
    switch (issues.value) {
      case '': return true;
      case 'any': return row.issues.length > 0;
      case 'none': return !row.issues.length;
      case 'limits': return row.limitations.length > 0;
      default: return row.issues.some((issue) => 'code-' + issue.code === issues.value);
    }
  }

  function update() {
    const words = normalize(search.value).trim().split(/\s+/);
    const matches = data.filter(({ row, index, test, combat }) =>
      (!manual.value || manual.value === 'status-' + row.manualStatus)
      && (!scenarios.value || scenarios.value === test || (scenarios.value === 'combat' && combat)
        || (scenarios.value === 'no-combat' && row.type === 'spells' && !combat))
      && matchesIssues(row) && words.every((word) => index.includes(word)));
    filtered = matches.filter(({ row }) => (!category || category === row.type)
      && (!level.value || (row.type === 'spells' && String(row.level) === level.value)));
    for (const [type, { button, count }] of tabs) {
      button.setAttribute('aria-pressed', String(category === type));
      count.textContent = type ? matches.filter(({ row }) => row.type === type).length : matches.length;
    }
    level.disabled = Boolean(category && category !== 'spells');
    byId('reset').disabled = !(category || search.value || filters.some((el) => el.value));
    page = 0;
    draw();
  }

  function section(parent, label) {
    const box = node('section');
    box.append(node('h3', label));
    parent.append(box);
    return box;
  }
  function field(parent, label, value, tone = '') {
    const line = node('div', undefined, 'field');
    line.append(node('span', label), node('strong', value, tone));
    parent.append(line);
  }
  function detailsOf(r) {
    const panel = node('div', undefined, 'panel');
    const facts = section(panel, 'Сведения о записи');
    field(facts, 'Режим', modes.get(r.mode) || r.mode || 'Не указан');
    field(facts, 'Адрес иконки', r.hasIcon ? 'Задан' : 'Отсутствует', r.hasIcon ? '' : 'warn');
    field(facts, 'Статус в базе', r.manualStatus || 'Не указан');
    facts.append(node('code', r.id));

    const checks = section(panel, 'Сценарии этого аудита');
    if (!r.scenarios.length) checks.append(node('p', 'Для этой записи исполняемых тестов в аудите нет.'));
    let scope;
    for (const item of r.scenarios) {
      if (item.scope && item.scope !== scope) {
        scope = item.scope;
        checks.append(node('h3', {payment:'Стоимость', rest:'Отдых', combat:'Применение в бою'}[scope] || scope));
      }
      const ok = item.status === 'passed';
      field(checks, item.name, ok ? 'Пройден' : 'Ошибка', ok ? 'ok' : 'bad');
    }
    const history = r.coverage;
    checks.append(node('h3', 'Историческое покрытие'));
    if (history) field(checks, history.scope, history.passed + ' из ' + history.required);
    else checks.append(node('p', 'Нет исторических данных.'));

    const notes = section(panel, 'Замечания');
    if (!r.issues.length) notes.append(node('p', 'Замечаний нет.'));
    for (const item of r.issues) notes.append(node('code', item.code, 'warn'), node('p', item.message));
    notes.append(node('h3', 'Ограничения из базы'));
    if (!r.limitations.length) notes.append(node('p', 'Не указаны.'));
    for (const text of r.limitations) notes.append(node('p', text));
    return panel;
  }

  function cell(parent, label, value, tone) {
    const el = node('span', undefined, 'cell');
    el.append(node('span', label, 'small-label'), node('span', value, tone));
    parent.append(el);
  }

  function entry({ row, test, failed }) {
    const details = node('details', undefined, 'entry');
    const summary = node('summary', undefined, 'grid');
    const heading = node('span', undefined, 'entity');
    heading.append(node('strong', row.name || 'Без названия'));
    const subtitle = [categories.get(row.type), row.type === 'spells' && row.level != null && levelName(row.level), row.cardNumber];
    heading.append(node('small', subtitle.filter(Boolean).join(' · ')));
    const tags = flags(row);
    if (tags.length) heading.append(node('small', tags.join(' · '), 'accent'));
    summary.append(heading);
    cell(summary, 'Статус в базе', row.manualLabel || row.manualStatus || 'Не указан');
    cell(summary, 'Схема', ...schema[row.schema]);
    cell(summary, 'Подготовка', ...projection[row.projection]);
    const count = row.scenarios.length;
    const combat = row.scenarios.filter(item => item.scope === 'combat').length;
    const scope = combat ? ' · в бою ' + combat : row.type === 'spells' ? ' · без боя' : '';
    const progress = count ? (count - failed) + ' из ' + count + scope : 'Нет тестов';
    cell(summary, 'Сценарии', progress, test === 'none' ? 'muted' : failed ? 'bad' : 'ok');
    cell(summary, 'Замечания', row.issues.length || 'Нет', row.issues.length ? 'warn' : 'muted');
    details.append(summary);
    details.addEventListener('toggle', () => {
      if (details.open && details.childElementCount === 1) details.append(detailsOf(row));
    });
    return details;
  }

  function draw() {
    const start = page * pageSize;
    const end = Math.min(start + pageSize, filtered.length);
    byId('found').textContent = 'Найдено ' + filtered.length + ' из ' + rows.length;
    byId('range').textContent = (start + 1) + '–' + end + ' из ' + filtered.length;
    byId('pager').hidden = filtered.length <= pageSize;
    byId('prev').disabled = page === 0;
    byId('next').disabled = end >= filtered.length;
    byId('empty').hidden = Boolean(filtered.length);
    byId('empty').textContent = rows.length ? 'Ничего не найдено. Измените запрос или сбросьте фильтры.' : 'В этом снимке нет записей.';
    byId('columns').hidden = !filtered.length;
    results.replaceChildren(...filtered.slice(start, end).map(entry));
  }

  search.oninput = update;
  for (const control of filters) control.onchange = () => {
    if (level.value) category = 'spells';
    update();
  };
  byId('reset').onclick = () => {
    for (const el of [search, ...filters]) el.value = '';
    category = '';
    update();
    search.focus();
  };
  function turnPage(amount) {
    page += amount;
    draw();
    byId('found').focus();
  }
  byId('prev').onclick = () => turnPage(-1);
  byId('next').onclick = () => turnPage(1);
  update();
}

/** Return a standalone, deterministic report. No catalog field is interpreted as markup or code. */
export function renderMechanicsReport(report) {
  const json = JSON.stringify({ source: report.source, rows: report.rows }).replaceAll('<', '\\u003c');
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Матрица механик · Bag of Holding</title>
<style>
:root {
  color-scheme: dark;
  --page:#101715; --surface:#18221e; --field:#111b18; --line:#36453c;
  --ink:#f2ecdc; --muted:#aebbb2; --gold:#e7c887; --edge:#877045;
  font: 15px/1.5 system-ui, sans-serif;
}
* { box-sizing:border-box }
[hidden] { display:none !important }
body { margin:0; color:var(--ink); background:radial-gradient(ellipse 75% 400px at 30% 0%, #23332a, transparent),var(--page) }
main { max-width:1420px; margin:auto; padding:36px 4vw }
header, .bar, #pager, footer, .field { display:flex; align-items:center; justify-content:space-between; gap:12px }
header { align-items:flex-start }
h1,h2,h3,p { margin:0 }
h1 { font:normal clamp(2.2rem,4vw,3.2rem)/1.15 Georgia,serif; color:var(--gold); margin:.28em 0 }
.brand { display:flex; gap:10px; align-items:center; color:var(--gold); letter-spacing:.19em; font:600 12px Georgia,serif }
header p { max-width:78ch; color:#d5dcce }
.source { max-width:300px; color:var(--muted); font-size:.85rem; border:1px solid var(--line); padding:10px 14px; border-radius:9px }
.source summary { cursor:pointer; color:var(--gold) }
code { display:block; font-size:.87rem; overflow-wrap:anywhere; color:var(--muted); margin:6px 0 }
small,.muted,label,.field>span,.panel p,footer { color:var(--muted) }
.ok { color:#91dbaf }
.bad { color:#ffa998 }
.warn { color:#f5c377 }
.accent { color:var(--gold) }
.metrics { display:grid; grid-template-columns:repeat(4,1fr); margin:28px 0; padding:16px 0; border-top:1px solid var(--edge); border-bottom:1px solid var(--line) }
.metrics div { padding:2px 22px; color:var(--muted); font-size:.9rem }
.metrics div+div { border-left:1px solid var(--line) }
.metrics strong { display:block; font:normal 2.1rem Georgia,serif; font-variant-numeric:tabular-nums }
#categories,.controls { display:flex; gap:8px; flex-wrap:wrap }
button,input,select { color:var(--ink); font:inherit; font-size:.92rem; background:var(--field); border:1px solid #495346; border-radius:7px; padding:10px 12px; min-height:42px }
button,select { cursor:pointer }
button, summary { transition:background .15s, border-color .15s }
button:disabled,select:disabled { opacity:.5; cursor:default }
button:enabled:hover,select:enabled:hover,input:hover { border-color:var(--gold) }
:focus-visible { outline:2px solid var(--gold); outline-offset:3px }
#categories button { display:flex; align-items:center; gap:12px; border-radius:24px; padding:8px 18px; background:transparent }
#categories span { opacity:.8; font-variant-numeric:tabular-nums }
#categories [aria-pressed=true] { color:#261d0d; background:var(--gold); font-weight:600; border-color:var(--gold) }
.controls { margin:18px 0; gap:12px }
label { display:flex; flex:1 1 152px; flex-direction:column; gap:5px; font-size:.85rem; min-width:0 }
.controls label:first-child { flex:1.75 1 250px }
input,select { width:100%; min-width:0; font-size:.95rem }
input::placeholder { color:#9ea99d }
.bar { margin:20px 0 12px }
#reset { color:var(--gold); background:none; border:none; padding-right:0 }
#found { font-size:1rem; color:#dfd7c6; font-weight:500; scroll-margin-top:20px }
.matrix { border:1px solid var(--line); border-radius:12px; background:var(--surface) }
.grid { display:grid; grid-template-columns:minmax(0,2fr) minmax(0,1.3fr) repeat(4,minmax(0,1fr)) 1rem; gap:16px; padding:15px 20px; align-items:center }
#columns { color:var(--gold); background:#262d22; font-size:.85rem; border-radius:12px 12px 0 0 }
.entry { border-top:1px solid var(--line) }
.entry summary { cursor:pointer; list-style:none; overflow-wrap:anywhere; font-size:.92rem }
.entry summary::-webkit-details-marker { display:none }
.entry summary::after { content:''; border:solid var(--gold); border-width:0 1.5px 1.5px 0; transform:rotate(45deg); width:8px; height:8px; justify-self:center }
.entry[open] summary::after { transform:rotate(-135deg) }
.entry summary:hover, .entry[open] summary { background:#232f26 }
.entry[open] { box-shadow:inset 3px 0 0 var(--gold) }
.entry:last-child { border-radius:0 0 12px 12px }
.entity { display:flex; flex-direction:column; gap:2px }
.entity strong { font:600 1.05rem/1.3 Georgia,serif }
small { font-size:.83rem }
.cell { display:grid; gap:3px; font-variant-numeric:tabular-nums }
.small-label { display:none; color:var(--muted); font-size:.8rem }
.panel { display:grid; grid-template-columns:1fr 1.1fr 1.2fr; gap:24px; background:#141e1a; padding:20px 24px; overflow-wrap:anywhere; font-size:.9rem; border-left:3px solid var(--edge) }
.panel section { min-width:0 }
.panel h3 { font:normal 1.1rem Georgia,serif; color:var(--gold); margin-bottom:8px }
.panel h3:not(:first-child) { margin-top:18px }
.panel p+p,.panel p+code { margin-top:10px }
.field { align-items:flex-start; margin:4px 0 }
.field strong { text-align:right; font-weight:500 }
#empty { padding:38px; text-align:center; color:var(--muted) }
#pager { padding:18px 0 }
footer { margin-top:24px; border-top:1px solid var(--line); padding:16px 0; line-height:1.6; font-size:.88rem }
@media(max-width:1050px) {
  .grid { padding:14px; gap:10px }
  #columns { display:none }
  .entry:first-child { border:0 }
  .small-label { display:block }
  .grid { grid-template-columns:repeat(5,minmax(0,1fr)) 1rem }
  .entity { grid-column:1/-2 }
  .entry summary::after { grid-area:1/-2 }
  .panel { grid-template-columns:1fr 1fr }
  .panel section:last-child { grid-column:1/-1 }
}
@media(max-width:760px) {
  main { padding:22px 4vw }
  header { flex-direction:column }
  .source { max-width:100% }
  .metrics { grid-template-columns:repeat(2,1fr); gap:12px 0; margin:20px 0 }
  .metrics div { padding:0 14px }
  .metrics div:nth-child(odd) { border:none; padding-left:0 }
  .metrics strong { font-size:1.8rem }
  #categories button { font-size:.86rem; padding:6px 11px; gap:6px }
  .controls { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)) }
  .controls label:first-child { grid-column:1/-1 }
  .controls select, .controls input { font-size:16px; padding:8px }
  .grid { grid-template-columns:repeat(2,minmax(0,1fr)) 1rem; align-items:start }
  .cell:nth-child(even) { grid-column:1 }
  .cell:nth-child(odd) { grid-column:2/-1 }
  .entry summary::after { margin-top:6px }
  .panel { grid-template-columns:1fr; gap:15px; padding:16px }
  #found, #reset, #pager { font-size:.84rem }
}
</style>
</head>
<body>
<main>
  <header>
    <div>
      <div class="brand"><svg aria-hidden="true" width="25" height="27" viewBox="0 0 26 28" fill="none" stroke="currentColor">
        <path d="M13 1 25 8v12l-12 7-12-7V8zM1 8l12-2 12 2-6 12-6 7-6-7zM13 1v5l-6 14h12L13 6M1 20h6m12 0h6"/>
      </svg>BAG OF HOLDING</div>
      <h1>Матрица механик</h1>
      <p hidden id="correction" class="warn"></p>
      <p>Ручной статус взят из базы. Автоматические сценарии проверяют списание, восстановление зарядов и применение заклинаний в бою. Раскройте запись, чтобы увидеть проверенные сценарии и ограничения.</p>
    </div>
    <details class="source"><summary>Источник данных</summary>
      <p>Миграция</p><code id="baseline"></code>
      <p>SHA-256 снимка</p><code id="sha"></code>
    </details>
  </header>
  <section class="metrics" aria-label="По всему каталогу">
    <div><strong id="total" class="accent"></strong>Всего записей</div>
    <div><strong id="flagged" class="warn"></strong>С замечаниями</div>
    <div><strong id="failed" class="bad"></strong>С ошибками сценариев</div>
    <div><strong id="untested"></strong>Без тестов в аудите</div>
  </section>
  <nav id="categories" aria-label="Категории"></nav>
  <div class="controls">
    <label>Поиск<input type="search" id="search" placeholder="Название, номер, код или ID" autocomplete="off"></label>
    <label>Круг заклинания<select id="level"><option value="">Все круги</option></select></label>
    <label>Ручной статус<select id="manual"><option value="">Все статусы</option></select></label>
    <label>Замечания<select id="issues">
      <option value="">Все записи</option><option value="any">Есть замечания</option>
      <option value="none">Без замечаний</option><option value="limits">Есть ограничения</option>
    </select></label>
    <label>Сценарии<select id="scenarios">
      <option value="">Все записи</option><option value="passed">Все пройдены</option>
      <option value="failed">Есть ошибки</option><option value="none">Нет тестов</option>
      <option value="combat">С боевым сценарием</option><option value="no-combat">Заклинания без боевого сценария</option>
    </select></label>
  </div>
  <div class="bar"><h2 id="found" tabindex="-1" aria-live="polite"></h2><button id="reset">Сбросить фильтры</button></div>
  <section class="matrix" aria-labelledby="found">
    <div class="grid" id="columns" aria-hidden="true"><span>Запись</span><span>Статус в базе</span><span>Схема</span><span>Подготовка</span><span>Сценарии</span><span>Замечания</span></div>
    <div id="results"></div>
    <p id="empty" hidden></p>
  </section>
  <nav id="pager" aria-label="Страницы" hidden><button id="prev">Назад</button><span id="range"></span><button id="next">Далее</button></nav>
  <footer>Историческое покрытие относится к предыдущим проверкам. Если у записи нет тестов в этом аудите, её поведение в игре здесь не проверялось.</footer>
  <noscript>Для поиска и просмотра записей включите JavaScript в браузере.</noscript>
</main>
<script type="application/json" id="catalog">${json}</script>
<script>(${showMatrix.toString()})();</script>
</body>
</html>`;
}
