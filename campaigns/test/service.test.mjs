import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import sharp from 'sharp';
import { createApp } from '../src/server.mjs';
import { stripSecrets } from '../src/content.mjs';
import { openStore } from '../src/store.mjs';

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'campaigns-test-'));
  const service = await createApp({ ...options, directory, authenticate: async token => ['alice', 'bob', 'claire'].includes(token) ? { id: token, username: token } : null });
  const server = service.app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/campaigns-api`;
  const guests = new Map();
  async function request(path, { method = 'GET', body, token = 'alice', headers = {}, noSession = false } = {}) {
    const cookie = guests.get(path.split('/')[2]);
    if (!noSession && cookie && path.startsWith('/public/')) headers = { Cookie: cookie, 'X-Campaign-Guest': '1', ...headers };
    const response = await fetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
    const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : await response.arrayBuffer();
    return { status: response.status, data, headers: response.headers };
  }
  t.after(async () => { await new Promise(resolve => server.close(resolve)); service.close(); if (!directory.startsWith(join(tmpdir(), 'campaigns-test-'))) throw Error('Unsafe cleanup'); await rm(directory, { recursive: true, force: true }); });
  await request('/campaigns', { method: 'POST', body: { id: 'world', name: 'Туманный берег', description: 'Мир' } });
  const file = async (id, kind = 'page', content = {}, options = {}) => (await request('/c/world/files', { method: 'POST', body: { id, kind, name: id, content, ...options } })).data;
  const share = async (file_id, mask) => {
    const link = await request(mask ? '/c/world/shares/fog' : '/c/world/shares', { method: 'POST', body: { ...mask, file_id } });
    assert.equal(link.status, 201);
    assert.equal(link.data.file_id, file_id ?? null);
    const { token } = link.data;
    const result = await request('/public/session', { method: 'POST', token });
    assert.equal(result.status, 201);
    guests.set(result.data.id, result.headers.get('set-cookie').split(';')[0]);
    return result.data.id;
  };
  const save = async file => request(`/c/world/files/${file.id}`, { method: 'PUT', body: file });
  return { service, request, file, share, save, directory, guests };
}

test('guest exchange uses distinct HttpOnly cookies and path IDs without authorizing one another', async t => {
  const { file, share, request, guests } = await fixture(t);
  await file('a'); await file('b');
  const first = await share('a'), second = await share('b');
  assert.notEqual(first, second);
  const a = '/public/' + first, b = '/public/' + second;
  assert.equal((await request(a, { noSession: true })).status, 401);
  assert.equal((await request(a, { headers: { Cookie: guests.get(second) } })).status, 401);
  assert.equal((await request(b, { headers: { Cookie: guests.get(first) } })).status, 401);
  assert.equal((await request(a + '/files/a')).status, 200);
  assert.equal((await request(b + '/files/a')).status, 404);
  assert.equal((await request(a + '/files/b')).status, 404);
  assert.equal((await request(b + '/files/b')).status, 200);
  assert.equal((await request(a + '/files/a/rolls', { method: 'POST', headers: { 'X-Campaign-Guest': '' } })).status, 403);
  assert.equal((await request('/public/session', { method: 'POST', token: null })).status, 401);
  const secret = (await request('/c/world/shares', { method: 'POST', body: { file_id: 'a' } })).data.token;
  const exchange = () => request('/public/session', { method: 'POST', token: secret });
  const welcome = await exchange();
  const header = welcome.headers.get('set-cookie');
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Strict/);
  assert.match(header, /Max-Age=900/);
  assert.ok(header.includes('Path=/campaigns-api/public/' + welcome.data.id));
  assert.ok(!header.includes(secret) && !JSON.stringify(welcome.data).includes(secret));
  assert.equal((await exchange()).data.id, welcome.data.id);
  const cookie = header.split(';')[0];
  assert.equal((await request('/public/' + welcome.data.id, { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await request('/public/' + 'a'.repeat(43), { headers: { Cookie: cookie } })).status, 404);
  await request('/c/world/shares', { method: 'DELETE', body: { file_id: 'a' } });
  assert.equal((await exchange()).status, 404);
  assert.equal((await request(a)).status, 404);
  assert.equal((await request(b)).status, 200);
});

test('health probes the real database and returns 503 when it cannot read the expected table', async t => {
  const { request, service } = await fixture(t);
  assert.deepEqual((await request('/health')).data, { service: 'campaigns', schema: 4, database: 'ok', status: 'ok', enabled: false });
  service.db.exec('ALTER TABLE files RENAME TO inaccessible_files');
  const failed = await request('/health');
  assert.equal(failed.status, 503);
  assert.deepEqual(failed.data, { service: 'campaigns', database: 'error', status: 'error' });
});

test('all owners share one quota including retained uploads and generated tiles', async t => {
  const { request, service, directory } = await fixture(t, { maxTotalUploadBytes: '1024' });
  await request('/campaigns', { token: 'bob', method: 'POST', body: { id: 'bob_world', name: 'Кампания' } });
  const upload = (token, cid, bytes, kind = 'asset') => {
    const body = new FormData(); body.set('kind', kind); body.set('file', new Blob([bytes]), 'picture');
    return request('/c/' + cid + '/upload', { token, method: 'POST', body });
  };
  const picture = await sharp({ create: { width: 120, height: 120, channels: 3, background: '#593' } }).png().toBuffer();
  assert.ok(picture.length < 1024);
  assert.equal((await upload('bob', 'bob_world', picture, 'map')).status, 413);
  const bytes = Buffer.concat([Buffer.from('%PDF-1.6'), Buffer.alloc(610)]);
  const uploads = await Promise.all([upload('alice', 'world', bytes), upload('bob', 'bob_world', bytes)]);
  assert.deepEqual(uploads.map(result => result.status).sort(), [201, 413]);
  const accepted = uploads.find(result => result.status === 201).data;
  const token = accepted.campaign_id === 'world' ? 'alice' : 'bob';
  await request('/c/' + accepted.campaign_id + '/files/' + accepted.id, { method: 'DELETE', token, body: { revision: 1 } });
  assert.equal((await upload('bob', 'bob_world', bytes)).status, 413);
  assert.equal(service.db.prepare('SELECT count(*) AS n FROM files').get().n, 1);
  const { uploadLimit } = await import('../src/uploadLimit.mjs');
  assert.equal((await uploadLimit(join(directory, 'uploads'), '1024')).remaining, 1024 - bytes.length);
  await assert.rejects(uploadLimit(join(directory, 'uploads'), '-1'), /CAMPAIGNS_MAX_TOTAL_UPLOAD_BYTES/);
  const remaining = Buffer.concat([Buffer.from('%PDF-1.6'), Buffer.alloc(1024 - bytes.length - 8)]);
  assert.equal((await upload('bob', 'bob_world', remaining)).status, 201);
  assert.equal((await upload('alice', 'world', bytes)).status, 413);
  assert.equal((await uploadLimit(join(directory, 'uploads'), '1024')).remaining, 0);
});
test('appearance metadata survives save, sharing and restart without rewriting old versions', async t => {
  const { request, file, save, share, directory } = await fixture(t);
  const first = await file('fortress', 'page', { markdown: 'Крепость' }, { icon: 'castle' });
  const second = await file('harbor', 'page', { markdown: 'Порт' }, { icon: 'anchor' });
  assert.equal(first.icon, 'castle'); assert.equal(second.icon, 'anchor');
  const changed = await save({ ...first, icon: 'shield' });
  assert.equal(changed.status, 200); assert.equal(changed.data.icon, 'shield');
  assert.equal((await request('/c/world/files/fortress/versions/1')).data.icon, 'castle');
  const legacyClient = { ...second }; delete legacyClient.icon;
  assert.equal((await save(legacyClient)).data.icon, 'anchor');
  assert.equal((await request('/c/world')).data.files.find(item => item.id === 'fortress').icon, 'shield');
  const token = await share();
  assert.equal((await request(`/public/${token}/files/harbor`, { token: null })).data.icon, 'anchor');
  const reopened = openStore(directory);
  assert.equal(reopened.prepare('SELECT icon FROM files WHERE id=?').get('fortress').icon, 'shield'); reopened.close();
  assert.equal((await save({ ...changed.data, icon: '__proto__' })).status, 400);
});

test('map and board appearances validate consistently for different nodes', async t => {
  const { file, request, save } = await fixture(t);
  const board = await file('board', 'board', { nodes: [
    { id: 'port', kind: 'pin', name: 'Порт', icon: 'anchor', color: 'blue', x: 50, y: 90 },
    { id: 'woods', kind: 'card', name: 'Лес', icon: 'trees', color: 'green', x: 400, y: 150 },
  ], edges: [] });
  assert.equal(board.content.nodes[0].icon, 'anchor'); assert.equal(board.content.nodes[1].color, 'green');
  const form = new FormData(); form.set('kind', 'map'); form.set('file', new Blob([await sharp({ create: { width: 32, height: 32, channels: 3, background: '#456' } }).png().toBuffer()], { type: 'image/png' }), 'map.png');
  const map = (await request('/c/world/upload', { method: 'POST', body: form })).data;
  const pins = [{ id: 'one', name: 'Крепость', x: .3, y: .5, icon: 'castle', color: 'rose' }, { id: 'two', name: 'Храм', x: .8, y: .2, icon: 'church', color: 'violet' }];
  const updated = await save({ ...map, content: { pins } });
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.data.content.pins.map(pin => [pin.icon, pin.color, pin.x, pin.y]), [['castle', 'rose', .3, .5], ['church', 'violet', .8, .2]]);
  for (const patch of [{ icon: 'unknown' }, { color: 'url(unsafe)' }, { x: 1.1 }]) assert.equal((await save({ ...updated.data, content: { pins: [{ ...pins[0], ...patch }] } })).status, 400);
  assert.equal((await save({ ...board, content: { nodes: [{ ...board.content.nodes[0], color: 'invalid' }], edges: [] } })).status, 400);
});

test('schema one migration preserves file contents, revision and historical snapshots', async t => {
  const { service, directory, file } = await fixture(t);
  await file('old', 'page', { markdown: 'Существующая история' });
  const before = service.db.prepare('SELECT content, revision FROM files WHERE id=?').get('old');
  const snapshot = service.db.prepare('SELECT snapshot FROM versions WHERE file_id=?').get('old');
  service.db.exec('ALTER TABLE files DROP COLUMN icon; PRAGMA user_version=1');
  const migrated = openStore(directory);
  assert.deepEqual(migrated.prepare('SELECT content, revision FROM files WHERE id=?').get('old'), before);
  assert.deepEqual(migrated.prepare('SELECT snapshot FROM versions WHERE file_id=?').get('old'), snapshot);
  assert.equal(migrated.prepare('SELECT icon FROM files WHERE id=?').get('old').icon, null);
  assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 4); migrated.close();
});

test('upgrading v3 keeps regular links, future layouts are never downgraded or modified', async t => {
  const { file, share, request, service, directory } = await fixture(t);
  await file('legacy');
  const link = await share('legacy');
  service.db.exec('DROP TABLE share_fog; PRAGMA user_version=3');
  const oldShares = service.db.prepare('SELECT * FROM shares').all();
  const upgraded = openStore(directory);
  assert.deepEqual(upgraded.prepare('SELECT * FROM shares').all(), oldShares);
  upgraded.close();
  assert.equal((await request('/public/' + link + '/files/legacy')).status, 200);
  assert.equal((await request('/health')).data.schema, 4);
  service.db.exec('DROP TABLE share_fog; PRAGMA user_version=5');
  assert.throws(() => openStore(directory), /Unsupported campaigns/);
  assert.equal(service.db.prepare('PRAGMA user_version').get().user_version, 5);
  assert.equal(service.db.prepare('PRAGMA table_info(share_fog)').all().length, 0);
  service.db.exec('PRAGMA user_version=4');
  assert.equal((await request('/health')).status, 503);
  assert.throws(() => openStore(directory), /share_fog/);
});

test('session extends old page schema, defaults to private and grants only explicitly published files', async t => {
  const { service, request, file, save, share, directory } = await fixture(t);
  const page = await file('inn', 'page', { markdown: 'Таверна\n:::secret\nSECRET TREASURE' });
  service.db.exec('ALTER TABLE files DROP COLUMN page_type; PRAGMA user_version=2');
  const migrated = openStore(directory);
  assert.equal(migrated.prepare('SELECT page_type FROM files WHERE id=?').get(page.id).page_type, null);
  migrated.close();
  const folder = await file('town', 'folder');
  await file('patron', 'page', { markdown: 'Заказчик' }, { parent_id: 'town' });
  await file('ambush');
  await file('hidden', 'page', {}, { hidden: true });
  const session = await file('journey', 'session', {
    date: '2027-04-04', phase: 'planned', markdown: 'К закату\n:::secret\nSECRET\n:::',
    notes: 'SECRET GM', branches: 'SECRET BRANCH', handout_set: 'SECRET_SET',
    characters: ['SECRET_HERO'], encounters: ['SECRET_ROOM'],
    links: [{ id: 'inn', role: 'places', shared: true }, { id: 'patron', role: 'people', shared: true },
      { id: 'ambush', role: 'material' }, { id: 'hidden', role: 'loot', shared: true }],
  });
  assert.equal(session.hidden, true);
  assert.equal((await request('/c/world/files/journey', { token: 'bob' })).status, 404);
  const world = '/public/' + await share();
  assert.equal((await request(world + '/files/journey')).status, 404);
  assert.equal((await request('/c/world/shares', { method: 'POST', body: { file_id: session.id } })).status, 400);
  const publish = { ...session, hidden: false };
  for (const patch of [{ date: '2027-02-31' }, { phase: 'random' }, { characters: ['.', '.'] },
    { links: [{ id: 'inn', role: 'map' }] }, { links: [{ id: 'outside', role: 'people' }] }]) {
    assert.equal((await save({ ...publish, content: { ...session.content, ...patch } })).status, 400);
  }
  const updated = (await save(publish)).data;
  assert.equal(updated.kind, 'session');
  assert.equal((await save(session)).status, 409);
  const reopened = openStore(directory);
  assert.deepEqual(JSON.parse(reopened.prepare('SELECT content FROM files WHERE id=?').get(session.id).content), session.content);
  reopened.close();
  assert.equal((await request('/c/world/files/journey/versions/1')).data.content.handout_set, 'SECRET_SET');
  const link = '/public/' + await share(session.id);
  for (const root of [world, link]) {
    const result = await request(root + '/files/journey', { token: null });
    assert.equal(result.status, 200);
    assert.deepEqual(Object.keys(result.data.content).sort(), ['date', 'links', 'markdown', 'phase']);
    assert.deepEqual(result.data.content.links.map(entry => entry.id), ['inn', 'patron']);
    assert.doesNotMatch(JSON.stringify(result.data), /SECRET|ambush/);
    assert.equal((await request(root + '/files/journey/versions/1')).status, 404);
    assert.equal((await request(root + '/files/journey', { method: 'PUT', body: publish })).status, 404);
  }
  assert.deepEqual((await request(link)).data.files.map(item => item.id).sort(), ['inn', 'journey', 'patron']);
  assert.equal((await request(link + '/files/inn')).data.content.markdown, 'Таверна');
  assert.equal((await request(link + '/files/ambush')).status, 404);
  await save({ ...folder, hidden: true });
  assert.equal((await request(link + '/files/patron')).status, 404);
  await save({ ...updated, content: { ...updated.content, links: [] } });
  assert.equal((await request(link + '/files/inn')).status, 404);
  await request('/c/world/shares', { method: 'DELETE', body: { file_id: session.id } });
  assert.equal((await request(link)).status, 404);
});

test('treasury and session editing reject stale writes and preserve isolation across two independent invitations', async t => {
  const { request, file, save, share } = await fixture(t);
  const purse = await file('party', 'treasury', { coins: { gp: 80 }, items: [{ id: 'sword', quantity: 3, notes: 'SECRET' }] });
  assert.equal(purse.hidden, true);
  assert.equal(purse.kind, 'treasury');
  assert.deepEqual(purse.content, { coins: { cp: 0, sp: 0, ep: 0, gp: 80, pp: 0 }, items: [{ id: 'sword', quantity: 3 }] });
  for (const bad of [{ coins: { gp: -1 } }, { items: [{ id: 'x', quantity: 2.5 }] },
    { items: [{ id: 'x', quantity: 1 }, { id: 'x', quantity: 5 }] }]) {
    assert.equal((await save({ ...purse, content: bad })).status, 400);
  }
  const opened = (await save({ ...purse, hidden: false })).data;
  const session1 = await file('first', 'session', { notes: 'SECRET A', links: [{ id: purse.id, role: 'treasury', shared: true }] });
  const session2 = await file('second', 'session', { notes: 'SECRET B', links: [{ id: purse.id, role: 'treasury', shared: false }] });
  for (const session of [session1, session2]) await save({ ...session, hidden: false });
  const bob = '/public/' + await share('first');
  const claire = '/public/' + await share('second');
  for (const [url, token, allowed, denied] of [[bob, 'bob', 'first', 'second'], [claire, 'claire', 'second', 'first']]) {
    assert.doesNotMatch(JSON.stringify((await request(url + '/files/' + allowed, { token })).data), /SECRET/);
    assert.equal((await request(url + '/files/' + denied, { token })).status, 404);
    assert.equal((await request('/c/world/files/' + allowed, { token })).status, 404);
    assert.equal((await request('/c/world/files/party', { token, method: 'PUT', body: opened })).status, 404);
    assert.equal((await request(url + '/files/party', { token, method: 'PUT', body: opened })).status, 404);
    assert.equal((await request(url + '/files/party/versions/1', { token })).status, 404);
  }
  const results = await Promise.all([10, 20].map(gp => save({ ...opened, content: { ...opened.content, coins: { gp } } })));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const accepted = results.find(result => result.status === 200).data;
  assert.equal((await request(bob + '/files/party', { token: 'bob' })).data.content.coins.gp, accepted.content.coins.gp);
  assert.equal((await request(claire + '/files/party', { token: 'claire' })).status, 404);
  assert.equal((await request('/c/world/files/party/versions/2')).data.content.coins.gp, 80);
  await save({ ...accepted, hidden: true });
  assert.equal((await request(bob + '/files/party')).status, 404);
  await request('/c/world/shares', { method: 'DELETE', body: { file_id: 'first' } });
  assert.equal((await request(bob)).status, 404);
  assert.equal((await request(claire)).status, 200);
});

test('session dice retry exactly once, shared rolls survive reconnect without leaking private rolls', async t => {
  const { request, file, save, share } = await fixture(t);
  const session = await file('game', 'session');
  await save({ ...session, hidden: false });
  const guest = '/public/' + await share('game') + '/files/game/rolls';
  const gm = '/c/world/files/game/rolls';
  const roll = (url, command_id, shared) => request(url, { method: 'POST', token: url === gm ? 'alice' : null,
    body: { command_id, formula: shared ? '1d20' : '1d4+333', shared } });
  await roll(gm, 'hidden_gm', false);
  await roll(guest, 'hidden_guest', false);
  const result = await roll(gm, 'gm1', true);
  assert.equal(result.status, 200);
  assert.deepEqual((await roll(gm, 'gm1', true)).data, result.data);
  await roll(guest, 'player1', true);
  assert.equal((await request(gm)).data.length, 3);
  const feed = (await request(guest, { token: null })).data;
  assert.deepEqual(feed.map(row => row.author), ['player', 'gm']);
  assert.doesNotMatch(JSON.stringify(feed), /1d4|command_id|alice|hidden/);
  await request('/c/world/shares', { method: 'DELETE', body: { file_id: session.id } });
  assert.equal((await request(guest)).status, 404);
});

test('map fog masks pixels on the server and blocks unmasked tiles, previews, download and pins', async t => {
  const { request, save, share } = await fixture(t);
  const form = new FormData(); form.set('kind', 'map');
  form.set('file', new Blob([await sharp({ create: { width: 240, height: 240, channels: 3, background: '#ff0000' } }).png().toBuffer()], { type: 'image/png' }), 'tower.png');
  const map = (await request('/c/world/upload', { method: 'POST', body: form })).data;
  const links = ['/public/' + await share(map.id), '/public/' + await share()];
  const pins = [{ id: 'first', name: 'SECRET PIN', x: .01, y: .01 }, { id: 'last', name: 'Башня', x: .8, y: .8, text: 'Путь\n:::secret\nSECRET' }];
  const masked = (await save({ ...map, content: { pins, fog: [0] } })).data;
  for (const link of links) {
    const path = link + '/files/' + map.id;
    const view = await request(path, { token: null });
    assert.equal(view.data.content.pins.length, 1);
    assert.doesNotMatch(JSON.stringify(view.data), /SECRET/);
    assert.equal((await request(path + '/tiles/8/0/0')).status, 404);
    for (const query of ['', '?preview=1', '?download=1']) {
      const { data, status } = await request(path + '/media' + query, { token: null, headers: { Range: 'bytes=0-64' } });
      assert.equal(status, 200);
      const pixels = await sharp(Buffer.from(data)).raw().toBuffer();
      assert.ok(pixels[3 * (240 * 5 + 5)] < 50);
      assert.ok(pixels[3 * (240 * 75 + 75)] > 220);
    }
  }
  assert.equal((await request('/c/world/files/' + map.id + '/tiles/8/0/0')).status, 200);
  assert.equal((await save({ ...masked, content: { pins, fog: [-1] } })).status, 400);
  await save({ ...masked, content: { pins, fog: [] } });
  assert.equal((await request(links[0] + '/files/' + map.id + '/tiles/8/0/0')).status, 200);
});

async function redMap(request) {
  const form = new FormData();
  form.set('kind', 'map');
  const png = await sharp({ create: { width: 240, height: 240, channels: 3, background: '#ff0000' } }).png().toBuffer();
  form.set('file', new Blob([png], { type: 'image/png' }), 'personal.png');
  const response = await request('/c/world/upload', { method: 'POST', body: form });
  assert.equal(response.status, 201);
  return response.data;
}

test('individual map and session links isolate pixels, pins and cached renders, including after clearing global fog', async t => {
  const { request, save, file, share, guests, service, directory } = await fixture(t);
  const source = await redMap(request);
  const pins = [0, 1, 2, 3].map(i => ({ id: 'p' + i, name: 'Пин ' + i, x: (i + .5) / 12, y: .04 }));
  const map = (await save({ ...source, content: { pins, fog: [0] } })).data;
  const session = await file('group', 'session', { notes: 'SECRET', links: [{ id: map.id, role: 'map', shared: true }] });
  const published = (await save({ ...session, hidden: false })).data;
  const mask = cells => ({ revision: map.revision, map_id: map.id, cells });
  const ordinary = await share(map.id);
  const a = await share(map.id, mask([1]));
  const b = await share(session.id, mask([2]));
  const c = await share(map.id, mask([3, 0]));
  const path = id => '/public/' + id + '/files/' + map.id;
  const count = () => service.db.prepare('SELECT count(*) n FROM share_fog').get().n;
  assert.equal(count(), 3);
  const reopened = openStore(directory);
  assert.deepEqual(reopened.prepare('SELECT cells FROM share_fog ORDER BY cells').all().map(row => row.cells), ['[1]', '[2]', '[3,0]']);
  // v3 checks file_id directly in the files set. No match is safe on rollback.
  assert.equal(reopened.prepare('SELECT count(*) n FROM shares s JOIN share_fog f USING(token_hash) JOIN files ON files.id=s.file_id').get().n, 0);
  reopened.close();
  assert.equal((await request(path(a), { headers: { Cookie: guests.get(b) } })).status, 401);
  assert.doesNotMatch(JSON.stringify((await request('/public/' + b + '/files/group')).data), /SECRET|share_fog|fog:|token_hash/);
  assert.equal((await request('/public/' + b)).data.file_id, session.id);
  const verify = async (id, hidden) => {
    const root = path(id);
    const view = await request(root, { token: null });
    assert.equal(view.status, 200);
    assert.deepEqual(view.data.content.fog, hidden);
    assert.deepEqual(view.data.content.pins.map(pin => pin.id), pins.filter((_,i) => !hidden.includes(i)).map(pin => pin.id));
    assert.equal((await request(root + '/tiles/8/0/0', { token: null })).status, 404);
    for (const suffix of ['', '?preview=1', '?download=1']) {
      const { data, status, headers } = await request(root + '/media' + suffix, { token: null, headers: { Range: 'bytes=0-63' } });
      assert.equal(status, 200);
      assert.equal(headers.get('content-type'), 'image/webp');
      assert.equal(headers.get('cache-control'), 'no-store');
      assert.equal(headers.get('content-range'), null);
      const pixels = await sharp(Buffer.from(data)).removeAlpha().raw().toBuffer();
      for (let i=0; i<4; i++) {
        const red = pixels[3 * (240 * 10 + i * 20 + 10)];
        assert.ok(hidden.includes(i) ? red < 50 : red > 220, 'Unexpected visibility in cell ' + i);
      }
    }
  };
  await Promise.all([verify(a, [0, 1]), verify(b, [0, 2]), verify(c, [0, 3]), verify(ordinary, [0])]);
  // Only the base map has a revision. Personal cells remain closed even
  // when the owner later clears every cell in that base layer.
  const latest = (await save({ ...map, content: { pins } })).data;
  await Promise.all([verify(a, [1]), verify(b, [2]), verify(c, [0, 3])]);
  assert.equal((await request(path(ordinary) + '/tiles/8/0/0')).status, 200);
  assert.equal((await request(path(ordinary) + '/media')).headers.get('content-type'), 'image/png');
  assert.deepEqual((await request('/c/world/files/' + map.id)).data, latest);
  assert.equal((await request('/c/world/files/' + map.id + '/tiles/8/0/0')).status, 200);
  const withdrawn = (await save({ ...published, content: { links: [] } })).data;
  for (const suffix of ['', '/tiles/8/0/0', '/media?download=1']) assert.equal((await request(path(b) + suffix)).status, 404);
  await save({ ...withdrawn, content: published.content });
  await verify(b, [2]);
  await request('/c/world/shares', { method: 'DELETE', body: { file_id: session.id } });
  assert.equal(count(), 2);
  assert.equal((await request(path(b) + '/media')).status, 404);
  await verify(a, [1]);
  const again = await share(session.id, { ...mask([3]), revision: latest.revision });
  await request('/c/world/shares', { method: 'DELETE', body: { file_id: map.id } });
  assert.equal(count(), 0);
  for (const id of [a, c, again, ordinary]) assert.equal((await request(path(id) + '/media')).status, 404);
});

test('personal links require the owner, current map and visible explicit grants, and fail closed on missing masks', async t => {
  const { request, save, file, share, service } = await fixture(t);
  const map = await redMap(request);
  const other = await redMap(request);
  const folder = await file('folder', 'folder', {}, { hidden: true });
  const page = await file('unrelated');
  const input = { file_id: map.id, map_id: map.id, revision: map.revision, cells: [3] };
  const send = (patch, token) => request('/c/world/shares/fog', { token, method: 'POST', body: { ...input, ...patch } });
  service.db.exec("CREATE TEMP TRIGGER refuse_fog BEFORE INSERT ON share_fog BEGIN SELECT RAISE(ABORT,'test'); END");
  assert.equal((await send({})).status, 500);
  assert.equal(service.db.prepare('SELECT COUNT(*) n FROM shares').get().n, 0);
  service.db.exec('DROP TRIGGER refuse_fog');
  assert.equal((await send({}, null)).status, 401);
  assert.equal((await send({}, 'bob')).status, 404);
  assert.equal((await send({ revision: 99 })).status, 409);
  for (const cells of [null, [], [1,1], ['1'], [-1], [1.25], [144]]) assert.equal((await send({ cells })).status, 400);
  for (const patch of [{ file_id: null }, { file_id: page.id }, { file_id: other.id }, { map_id: other.id },
    { file_id: page.id, map_id: page.id }, { map_id: 'missing' }]) assert.equal((await send(patch)).status, 400);
  assert.equal((await request('/c/world/shares', { method: 'POST', body: input })).status, 400);
  const session = await file('planning', 'session', { links: [{ id: map.id, role: 'map', shared: true }] });
  assert.equal((await send({ file_id: session.id })).status, 400);
  const hiddenLink = (await save({ ...session, hidden: false, content: { links: [{ id: map.id, role: 'map', shared: false }] } })).data;
  assert.equal((await send({ file_id: session.id })).status, 400);
  assert.equal(service.db.prepare('SELECT COUNT(*) n FROM shares').get().n, 0);
  await save({ ...hiddenLink, content: session.content });
  const link = await share(session.id, input);
  const direct = await share(map.id, input);
  const hidden = (await save({ ...map, parent_id: folder.id })).data;
  assert.equal((await send({ revision: hidden.revision })).status, 400);
  for (const id of [link, direct]) {
    assert.equal((await request('/public/' + id + '/files/' + map.id + '/media')).status, 404);
  }
  const restored = (await save({ ...hidden, parent_id: null })).data;
  service.db.exec('DELETE FROM share_fog');
  for (const id of [link, direct]) {
    assert.equal((await request('/public/' + id + '/files/' + map.id + '/media')).status, 404);
  }
  const next = await share(session.id, { map_id: map.id, revision: restored.revision, cells: [4] });
  await request('/c/world/shares', { method: 'DELETE', body: {} });
  assert.equal((await request('/public/' + next)).status, 404);
  const last = await share(session.id, { map_id: map.id, revision: restored.revision, cells: [5] });
  assert.equal((await request('/c/world/files/' + map.id, { method: 'DELETE', body: { revision: restored.revision } })).status, 204);
  assert.equal((await request('/public/' + last)).status, 404);
  assert.equal(service.db.prepare('SELECT COUNT(*) n FROM share_fog').get().n, 0);
});

test('strict ownership, no anonymous fallback, hierarchy validation and optimistic revisions', async t => {
  const { request, file, save } = await fixture(t);
  assert.equal((await request('/campaigns', { token: null })).status, 401);
  assert.equal((await request('/campaigns', { token: 'invalid' })).status, 401);
  assert.equal((await request('/c/world', { token: 'bob' })).status, 404);
  const folder = await file('folder', 'folder');
  const child = await file('child', 'folder', {}, { parent_id: folder.id });
  assert.equal((await save({ ...folder, parent_id: child.id })).status, 400);
  const page = await file('page', 'page', { markdown: 'Версия 1' }, { parent_id: child.id });
  assert.equal((await save({ ...page, content: { markdown: 'Версия 2' } })).status, 200);
  assert.equal((await save({ ...page, content: { markdown: 'Потерянное обновление' } })).status, 409);
  assert.equal((await request('/c/world/files/page')).data.content.markdown, 'Версия 2');
  assert.equal((await request('/c/world/files/page/versions/1')).data.content.markdown, 'Версия 1');
  assert.equal((await request('/c/world/files/folder', { method: 'DELETE', body: { revision: 1 } })).status, 400);
  assert.equal((await request('/c/world/files/page', { method: 'PUT', token: 'bob', body: page })).status, 404);
});

test('public projection excludes secrets, hidden ancestors, pins, board cards and templates', async t => {
  const { request, file, share, save } = await fixture(t);
  const folder = await file('hidden-folder', 'folder', {}, { hidden: true });
  await file('hidden-child', 'page', { markdown: 'TOP SECRET CHILD' }, { parent_id: folder.id });
  const hidden = await file('secret-page', 'page', { markdown: 'TOP SECRET' }, { hidden: true });
  await file('template', 'template', { markdown: 'PRIVATE TEMPLATE' });
  await file('visible', 'page', { markdown: 'Публично\n:::secret\nNEVER SEND\n:::\n[Hidden label](file:secret-page)\n:::secret\nUNCLOSED' });
  await file('board', 'board', { nodes: [
    { id: 'a', kind: 'pin', x: 10, y: 10, name: 'Open', text: 'Visible', target: 'visible' },
    { id: 'b', x: 100, y: 10, name: 'Hidden', target: hidden.id },
    { id: 'c', x: 100, y: 100, name: 'Private', hidden: true },
  ], edges: [{ id: 'e', from: 'a', to: 'b' }] });
  const token = await share();
  const tree = await request(`/public/${token}`, { token: null });
  assert.deepEqual(tree.data.files.map(file => file.id).sort(), ['board', 'visible']);
  const page = await request(`/public/${token}/files/visible`, { token: null });
  assert.equal(page.data.content.markdown, 'Публично\n[Недоступный файл]');
  const board = (await request(`/public/${token}/files/board`, { token: null })).data;
  assert.equal(board.content.nodes.length, 1); assert.equal(board.content.edges.length, 0);
  assert.equal(board.content.nodes[0].kind, 'pin'); assert.equal(board.content.nodes[0].target, 'visible');
  for (const id of ['secret-page', 'hidden-child', 'template']) assert.equal((await request(`/public/${token}/files/${id}`, { token: null })).status, 404);
  assert.equal((await request('/c/world/shares', { method: 'POST', body: { file_id: hidden.id } })).status, 400);
  const visible = (await request('/c/world/files/visible')).data;
  await save({ ...visible, hidden: true });
  assert.equal((await request(`/public/${token}/files/visible`, { token: null })).status, 404);
  await request('/c/world/shares', { method: 'DELETE', body: {} });
  assert.equal((await request(`/public/${token}`, { token: null })).status, 404);
});

test('uploads, 8K tiled map, MIME checks, byte ranges and scoped embedded media', async t => {
  const { request, file, share, save } = await fixture(t);
  async function upload(bytes, filename, kind, mime) {
    const body = new FormData(); body.append('kind', kind); body.append('name', filename); body.append('file', new Blob([bytes], { type: mime }), filename);
    return request('/c/world/upload', { method: 'POST', body });
  }
  const bytes = await sharp({ create: { width: 8192, height: 4096, channels: 3, background: '#58745b' } }).png().toBuffer();
  const map = await upload(bytes, 'Карта.png', 'map', 'image/png');
  assert.equal(map.status, 201); assert.equal(map.data.width, 8192);
  const asset = await upload(await sharp(bytes).resize(32, 16).png().toBuffer(), 'Image.png', 'asset', 'image/png');
  assert.equal(asset.status, 201);
  assert.equal((await upload(Buffer.from('<html><script>alert(1)</script></html>'), 'bad.png', 'map', 'image/png')).status, 400);
  assert.equal((await upload(Buffer.from('# Заголовок\n\nТекст'), 'article.md', 'page', 'text/markdown')).status, 201);
  assert.equal((await request(`/c/world/files/${map.data.id}/tiles/13/0/0`)).status, 200);
  assert.equal((await request(`/c/world/files/${map.data.id}/tiles/99/0/0`)).status, 404);
  assert.equal((await request(`/c/world/files/${map.data.id}/media`, { token: null })).status, 401);
  const authenticated = await request('/c/world');
  const cookie = authenticated.headers.get('set-cookie').split(';')[0];
  assert.equal((await request('/c/world', { token: null, headers: { Cookie: cookie } })).status, 401);
  assert.equal((await request(`/c/world/files/${map.data.id}/tiles/13/0/0`, { token: null, headers: { Cookie: cookie } })).status, 200);
  assert.equal((await request('/c/world/files', { method: 'POST', token: null, headers: { Cookie: cookie }, body: { id: 'csrf', name: 'csrf', kind: 'page' } })).status, 401);
  const logout = await request('/session', { method: 'DELETE', token: null, headers: { Cookie: cookie } });
  assert.equal(logout.status, 204); assert.match(logout.headers.get('set-cookie'), /Expires=Thu, 01 Jan 1970/);
  const ranged = await request(`/c/world/files/${asset.data.id}/media`, { headers: { Range: 'bytes=0-9' } });
  assert.equal(ranged.status, 206); assert.equal(ranged.data.byteLength, 10);
  const page = await file('page', 'page', { markdown: `![Pic](file:${asset.data.id})\n[Map](file:${map.data.id})` });
  const link = await share(page.id);
  assert.equal((await request(`/public/${link}/files/${asset.data.id}/media`, { token: null })).status, 200);
  assert.equal((await request(`/public/${link}/files/${map.data.id}/media`, { token: null })).status, 404);
  assert.equal((await request(`/public/${link}/files/${map.data.id}/tiles/13/0/0`, { token: null })).status, 404);
  await save({ ...asset.data, hidden: true });
  assert.equal((await request(`/public/${link}/files/${asset.data.id}/media`, { token: null })).status, 404);
  const secretPinMap = await save({ ...map.data, content: { pins: [
    { id: 'one', name: 'Open', text: '', x: .2, y: .3 },
    { id: 'two', name: 'Hidden', text: 'Secret', hidden: true, x: .4, y: .5 },
    { id: 'three', name: 'Link hidden', target: asset.data.id, x: .5, y: .5 },
  ] } });
  assert.equal(secretPinMap.status, 200);
  const campaignLink = await share();
  const publicMap = await request(`/public/${campaignLink}/files/${map.data.id}`, { token: null });
  assert.equal(publicMap.data.content.pins.length, 1);
});

test('same generic dice calculation for different pages, durable idempotent receipt', async t => {
  const { request, file, share, service, directory } = await fixture(t);
  await file('first', 'page', { markdown: '{{roll:2d6 + 3}}' });
  await file('second', 'page', { markdown: '{{roll:1к20 - 2}}' });
  const first = await request('/c/world/files/first/rolls', { method: 'POST', body: { formula: '2d6 + 3', command_id: 'one' } });
  assert.equal(first.status, 200); assert.ok(first.data.total >= 5 && first.data.total <= 15);
  const retry = await request('/c/world/files/first/rolls', { method: 'POST', body: { formula: '2d6 + 3', command_id: 'one' } });
  assert.deepEqual(retry.data, first.data);
  const second = await request('/c/world/files/second/rolls', { method: 'POST', body: { formula: '1к20 - 2', command_id: 'two' } });
  assert.equal(second.status, 200); assert.ok(second.data.total >= -1 && second.data.total <= 18);
  assert.equal((await request('/c/world/files/second/rolls', { method: 'POST', body: { formula: '2d6 + 3', command_id: 'one' } })).status, 409);
  assert.equal((await request('/c/world/files/first/rolls', { method: 'POST', body: { formula: '9999d20', command_id: 'bad' } })).status, 400);
  assert.equal((await request('/c/world/files/first/rolls', { method: 'POST', body: { formula: 'process.exit()', command_id: 'bad' } })).status, 400);
  const link = await share('first');
  assert.equal((await request(`/public/${link}/files/first/rolls`, { token: null, method: 'POST', body: { formula: '1d4', command_id: 'guest' } })).status, 200);
  // A second connection sees the durable receipt, not an in-memory result.
  const { openStore } = await import('../src/store.mjs');
  const reopened = openStore(directory);
  assert.equal(JSON.parse(reopened.prepare('SELECT result FROM rolls WHERE command_id=? AND actor=?').get('one', 'alice').result).total, first.data.total);
  reopened.close();
  assert.equal(service.db.prepare('SELECT count(*) AS n FROM rolls WHERE command_id=?').get('one').n, 1);
});

test('unclosed and nested secrets fail closed', () => {
  assert.equal(stripSecrets('A\n:::secret\nB\n:::secret\nC\n:::\nD\n:::\nE'), 'A\nE');
  assert.equal(stripSecrets('A\n:::secret\nB'), 'A');
});
