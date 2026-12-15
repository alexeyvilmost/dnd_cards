// Local acceptance data only. No production addresses or credentials accepted.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
const base = process.env.CAMPAIGNS_DEMO_ORIGIN || 'http://127.0.0.1:3015';
const origin = new URL(base);
if (origin.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(origin.hostname)) throw Error('Local acceptance origin required');
const password = process.env.CAMPAIGNS_DEMO_PASSWORD;
if (!password) throw Error('Set CAMPAIGNS_DEMO_PASSWORD for the local demo account');
const login = { username: 'campaigns_demo', password };
await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...login, email: 'campaigns-demo@example.test', display_name: 'Мастер кампаний' }) });
const auth = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(login) });
if (!auth.ok) throw Error(`Local login failed: ${auth.status}`);
const { token } = await auth.json();
async function api(path, method = 'GET', body) {
  const response = await fetch(`${base}/campaigns-api${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body instanceof FormData ? {} : { 'Content-Type': 'application/json' }) }, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
  const data = await response.json(); if (!response.ok) throw Error(JSON.stringify(data)); return data;
}
const campaign = await api('/campaigns', 'POST', { id: 'mist-coast-demo', name: 'Хроники Туманного берега', description: 'Там, где река встречается с морем, старые дороги ведут к забытым обещаниям. Кампания об исследовании, долгах и тайнах прибрежных городов.' });
const scope = `/c/${campaign.id}`;
const current = await api(scope);
if (current.files.length) { console.log(`Demo already exists: ${base}/campaigns/${campaign.id}`); process.exit(0); }
const create = (id, kind, name, content = {}, parent_id = null, hidden = false) => api(`${scope}/files`, 'POST', { id, kind, name, content, parent_id, hidden });
await create('places', 'folder', 'Места');
await create('people', 'folder', 'Люди и фракции');
await create('secrets', 'folder', 'За ширмой', {}, null, true);
const intro = await create('beginning', 'page', 'Перед первой встречей', { markdown: '# Добро пожаловать на Туманный берег\n\nТри дня пути отделяют вас от моря. В низинах ещё лежит туман, а над старой переправой давно не зажигают огней.\n\n> «Если услышишь колокол под водой — не считай удары».\n> — поговорка жителей берега\n\n## Наше приключение\n\n- Исследуйте [старую переправу](file:crossing).\n- Познакомьтесь с [Эллиром](file:ell ir).\n- Сохраните то, что найдёте, в общей истории.\n\n## Случайная встреча\n\nБросьте {{roll:1d6}} перед дорогой.\n\n| Кость | Встреча |\n| --- | --- |\n| 1–2 | Караван с разбитым колесом |\n| 3–4 | Следы на влажном песке |\n| 5–6 | Путник, который знает ваше имя |\n\n:::secret\nКолокол принадлежит затонувшему храму. Эллир знает дорогу, но скрывает цену прохода. Этот блок видит только мастер.\n:::\n' });
await create('crossing', 'page', 'Старая переправа', { markdown: '# Старая переправа\n\nКаменные опоры ещё держатся, но деревянный настил смыло весенней водой. На берегу стоит пустая лодка.\n\n> У реки всегда есть две стороны. У обещания — тоже.\n\n## Что можно найти\n\nМедный жетон, потухший фонарь и верёвку с тремя узлами.\n\nСодержимое кошелька: {{roll:2d6 + 3}} серебряных монет.\n\n:::secret\nПод центральной опорой спрятан ключ от архива.\n:::\n' }, 'places');
await create('ellir', 'page', 'Эллир, хранитель переправы', { markdown: '# Эллир\n\nМолчаливый перевозчик в плаще цвета мокрого камня. Помнит всех, кто когда-либо пересекал реку.\n\n## Желание\n\nВернуть колокол в храм, прежде чем туман накроет долину.\n\n## Связи\n\nЖивёт у [старой переправы](file:crossing).\n' }, 'people');
await create('secret-plan', 'page', 'Истинная цена переправы', { markdown: '# Только для мастера\n\nЭллир связан древней клятвой. Его история откроется после третьей встречи.' }, 'secrets');
await create('place-template', 'template', 'Новое место', { markdown: '# Название места\n\nПервое впечатление и атмосфера.\n\n## Кто здесь живёт\n\n## Что здесь можно найти\n\n:::secret\nТайна этого места.\n:::\n' });
async function upload(path, kind, name, mime) {
  const bytes = await readFile(new URL(path, import.meta.url));
  const body = new FormData(); body.append('kind', kind); body.append('name', name); body.append('file', new Blob([bytes], { type: mime }), name);
  return api(`${scope}/upload`, 'POST', body);
}
const map = await upload('../../frontend/public/assets/battle-maps/valley-river-v2.png', 'map', 'Долина у переправы.png', 'image/png');
await api(`${scope}/files/${map.id}`, 'PUT', { ...map, content: { pins: [
  { id: 'crossing-pin', name: 'Старая переправа', text: 'Каменные опоры на берегу реки. Здесь начинается дорога к морю.', x: .48, y: .52, target: 'crossing', hidden: false },
  { id: 'ellir-pin', name: 'Хижина перевозчика', text: 'На двери висит потухший фонарь.', x: .7, y: .3, target: 'ellir', hidden: false },
  { id: 'secret-pin', name: 'Вход в затонувший храм', text: 'Видно только мастеру.', x: .3, y: .75, target: 'secret-plan', hidden: true },
] } });
const image = await upload('../../frontend/public/assets/battle-maps/watchpost-floor-v1.png', 'asset', 'Сторожевая застава.png', 'image/png');
await create('connections', 'board', 'Нити истории', { nodes: [
  { id: 'n1', x: 80, y: 160, name: 'Эллир', text: 'Хранитель переправы. Знает больше, чем говорит.', target: 'ellir', color: 'green' },
  { id: 'n2', x: 430, y: 80, name: 'Старая переправа', text: 'Все дороги к морю проходят здесь.', target: 'crossing', image: image.id, color: 'sand' },
  { id: 'n3', x: 790, y: 220, name: 'Затонувший храм', text: 'Источник тумана и забытых обещаний.', target: 'secret-plan', hidden: true, color: 'rose' },
], edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'охраняет', arrow: true }, { id: 'e2', from: 'n2', to: 'n3', label: 'тайная дорога', arrow: true }] });
const spellResponse = await fetch(`${base}/api/spells?limit=1&fields=list`, { headers: { Authorization: `Bearer ${token}` } });
const spells = spellResponse.ok ? await spellResponse.json() : {};
let markdown = intro.content.markdown.replace('file:ell ir', 'file:ellir');
markdown += `\n## Материалы кампании\n\n[Карта долины](file:${map.id}) · [Нити истории](file:connections)\n\n![Сторожевая застава](file:${image.id})\n`;
if (spells.spells?.[0]) markdown += `\n## Из библиотеки\n\n[${spells.spells[0].name}](entity:spell:${spells.spells[0].id})\n`;
await api(`${scope}/files/${intro.id}`, 'PUT', { ...intro, content: { markdown } });
const share = await api(`${scope}/shares`, 'POST', {});
await mkdir(new URL('../../outputs/campaigns-acceptance/', import.meta.url), { recursive: true });
await writeFile(new URL('../../outputs/campaigns-acceptance/demo.json', import.meta.url), JSON.stringify({ campaign: campaign.id, map: map.id, image: image.id, guestURL: `${base}/campaigns/share/${share.token}`, ownerURL: `${base}/campaigns/${campaign.id}?file=beginning`, username: login.username }, null, 2));
console.log(`Demo ready: ${base}/campaigns/${campaign.id}?file=beginning`);
console.log('Guest link saved in outputs/campaigns-acceptance/demo.json');
