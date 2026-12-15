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

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'campaigns-test-'));
  const service = await createApp({ directory, authenticate: async token => token === 'alice' || token === 'bob' ? { id: token, username: token } : null });
  const server = service.app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/campaigns-api`;
  async function request(path, { method = 'GET', body, token = 'alice', headers = {} } = {}) {
    const response = await fetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
    const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : await response.arrayBuffer();
    return { status: response.status, data, headers: response.headers };
  }
  t.after(async () => { await new Promise(resolve => server.close(resolve)); service.close(); if (!directory.startsWith(join(tmpdir(), 'campaigns-test-'))) throw Error('Unsafe cleanup'); await rm(directory, { recursive: true, force: true }); });
  await request('/campaigns', { method: 'POST', body: { id: 'world', name: 'Туманный берег', description: 'Мир' } });
  const file = async (id, kind = 'page', content = {}, options = {}) => (await request('/c/world/files', { method: 'POST', body: { id, kind, name: id, content, ...options } })).data;
  const share = async file_id => (await request('/c/world/shares', { method: 'POST', body: { file_id } })).data.token;
  const save = async file => request(`/c/world/files/${file.id}`, { method: 'PUT', body: file });
  return { service, request, file, share, save, directory };
}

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
  assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 2); migrated.close();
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
