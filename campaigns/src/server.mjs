import express from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openStore, transaction, unpack } from './store.mjs';
import { assert, problem, name, icon, content, ID, visibleFiles, publicContent, embeddedIDs, stripSecrets, fogCells } from './content.mjs';
import { roll } from './dice.mjs';
import { mapPreview } from './fog.mjs';
import { guestSessions } from './guest.mjs';
import { uploadLimit } from './uploadLimit.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
const summary = file => {
  const { content, ...rest } = file;
  return file.kind === 'session' ? { ...rest, session: { date: content.date, phase: content.phase } } : rest;
};
const MAX_UPLOAD = 128 * 1024 * 1024;
const MAX_CAMPAIGN = 2 * 1024 * 1024 * 1024;
// ':' cannot occur in a valid file ID. A v3 binary cannot interpret this
// link as an ordinary invitation if the deployment is rolled back.
const FOG_PREFIX = 'fog:';

export async function createApp({ directory = process.env.CAMPAIGNS_DATA_DIR || './data',
  enabled = process.env.CAMPAIGNS_ENABLED === '1',
  maxTotalUploadBytes = process.env.CAMPAIGNS_MAX_TOTAL_UPLOAD_BYTES,
  identityURL = process.env.BAG_API_URL || 'http://127.0.0.1:8080', authenticate } = {}) {
  directory = resolve(directory);
  const uploads = join(directory, 'uploads');
  const obscuredPreview = mapPreview(uploads);
  const temporary = join(directory, 'incoming');
  await mkdir(uploads, { recursive: true });
  await mkdir(temporary, { recursive: true });
  const quota = await uploadLimit(uploads, maxTotalUploadBytes);
  const db = openStore(directory);
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    next();
  });
  app.use(express.json({ limit: '2mb' }));
  const api = express.Router();
  app.use('/campaigns-api', api);
  api.get('/health', (_req, res) => {
    try {
      const { user_version: schema } = db.prepare('PRAGMA user_version').get();
      db.prepare('SELECT id,page_type FROM files LIMIT 1').get();
      db.prepare('SELECT token_hash,map_id,cells FROM share_fog LIMIT 1').get();
      if (schema !== 4) throw new Error('Unexpected schema');
      res.json({ status: 'ok', service: 'campaigns', schema, database: 'ok', enabled: enabled === true });
    } catch {
      res.status(503).json({ status: 'error', service: 'campaigns', database: 'error' });
    }
  });

  // A Bearer is mandatory for mutations. HttpOnly cookie is only a transport
  // for images, tiles and media elements, which cannot set Authorization.
  const identityCache = new Map();
  api.delete('/session', (req, res) => {
    const token = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('campaigns_session='))?.slice(18);
    if (token) identityCache.delete(digest(token));
    res.clearCookie('campaigns_session', { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true', path: '/campaigns-api' });
    res.status(204).end();
  });
  async function auth(req, res, next) {
    const header = req.get('Authorization');
    const mediaCookie = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('campaigns_session='))?.slice(18);
    const mediaRead = (req.method === 'GET' || req.method === 'HEAD') && /\/files\/[^/]+\/(?:media|tiles\/\d+\/\d+\/\d+)$/.test(req.path);
    const token = header?.match(/^Bearer (\S+)$/)?.[1] || (mediaRead ? mediaCookie : null);
    assert(token, 'Войдите в аккаунт Bag of Holding', 401);
    let user;
    const key = digest(token);
    const cached = identityCache.get(key);
    if (cached && cached.until > Date.now()) user = cached.user;
    else {
      if (authenticate) user = await authenticate(token);
      else {
        let response;
        try { response = await fetch(`${identityURL}/api/auth/profile`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000), redirect: 'error' }); }
        catch { throw problem(503, 'Сервис авторизации недоступен. Данные кампании сохранены.'); }
        assert(response.ok, response.status >= 500 ? 'Сервис авторизации недоступен' : 'Сессия истекла. Войдите снова', response.status >= 500 ? 503 : 401);
        user = await response.json();
      }
      assert(user?.id && user.username !== 'public', 'Требуется личный аккаунт', 401);
      if (identityCache.size > 1000) identityCache.clear();
      identityCache.set(key, { user, until: Date.now() + 15000 });
    }
    req.user = user.id;
    if (header) res.cookie('campaigns_session', token, { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true', path: '/campaigns-api', maxAge: 8 * 60 * 60 * 1000 });
    next();
  }
  function campaign(req, _res, next) {
    req.campaign = db.prepare('SELECT * FROM campaigns WHERE id=? AND owner=?').get(req.params.cid, req.user);
    assert(req.campaign, 'Кампания не найдена', 404); next();
  }
  function fileMetadata(cid) {
    return db.prepare(`SELECT id,campaign_id,parent_id,kind,page_type,name,icon,hidden,mime,size,width,height,revision,created_at,updated_at,
      CASE WHEN page_type='session' THEN json_object('date',json_extract(content,'$.date'),'phase',json_extract(content,'$.phase')) ELSE '{}' END AS content
      FROM files WHERE campaign_id=? AND deleted=0 ORDER BY (kind='folder') DESC,name COLLATE NOCASE`).all(cid);
  }
  function fileRow(cid, id) {
    const row = db.prepare('SELECT * FROM files WHERE id=? AND campaign_id=? AND deleted=0').get(id, cid);
    assert(row, 'Файл не найден', 404); return row;
  }
  function checkParent(cid, parent, ownID) {
    const visited = new Set(ownID ? [ownID] : []);
    while (parent) {
      assert(!visited.has(parent), 'Нельзя переместить папку внутрь себя');
      visited.add(parent);
      const row = fileRow(cid, parent);
      assert(row.kind === 'folder', 'Родитель должен быть папкой'); parent = row.parent_id;
    }
  }
  function saveVersion(row) {
    db.prepare('INSERT INTO versions(file_id,revision,snapshot,created_at) VALUES(?,?,?,?)').run(row.id, row.revision, JSON.stringify(unpack(row)), now());
  }
  function checkedContent(cid, kind, value, prior) {
    const data = content(kind, value);
    if (kind === 'session') {
      for (const link of data.links) {
        const target = db.prepare('SELECT kind,page_type FROM files WHERE campaign_id=? AND id=? AND deleted=0').get(cid, link.id);
        // Keep unresolved references after a soft delete so the master can remove them.
        if (!target && prior?.links.some(old => old.id === link.id && old.role === link.role)) continue;
        assert(target && target.page_type !== 'session' && !['folder', 'template'].includes(target.kind), 'Выберите файл этой кампании');
        assert((link.role === 'treasury') === (target.page_type === 'treasury'), 'Выберите казну группы');
        assert(link.role !== 'map' || target.kind === 'map', 'Выберите карту кампании');
      }
    }
    return data;
  }
  function insertFile(cid, input, media = {}) {
    assert(typeof input.id === 'string' && ID.test(input.id), 'Некорректный ID файла');
    assert(['folder', 'page', 'template', 'map', 'board', 'asset', 'session', 'treasury'].includes(input.kind), 'Неизвестный тип файла');
    assert(!['map', 'asset'].includes(input.kind) || media.blob, 'Сначала загрузите файл');
    assert(input.parent_id == null || typeof input.parent_id === 'string', 'Некорректная папка');
    checkParent(cid, input.parent_id);
    const existing = db.prepare('SELECT * FROM files WHERE id=?').get(input.id);
    if (existing) {
      assert(existing.campaign_id === cid && !existing.deleted && existing.name === name(input.name) && unpack(existing).kind === input.kind, 'ID уже занят', 409);
      return unpack(existing);
    }
    const timestamp = now();
    const subtype = ['session', 'treasury'].includes(input.kind) ? input.kind : null;
    db.prepare(`INSERT INTO files(id,campaign_id,parent_id,kind,page_type,name,icon,hidden,content,blob,mime,size,width,height,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(input.id, cid, input.parent_id || null, subtype ? 'page' : input.kind, subtype,
        name(input.name), icon(input.icon), subtype || input.hidden ? 1 : 0,
        JSON.stringify(checkedContent(cid, input.kind, input.content)), media.blob || null, media.mime || null, media.size || 0, media.width || null, media.height || null, timestamp, timestamp);
    db.prepare('UPDATE campaigns SET updated_at=? WHERE id=?').run(timestamp, cid);
    return unpack(fileRow(cid, input.id));
  }

  api.get('/campaigns', auth, (req, res) => res.json(db.prepare('SELECT * FROM campaigns WHERE owner=? ORDER BY updated_at DESC').all(req.user)));
  api.post('/campaigns', auth, (req, res) => {
    const input = req.body;
    assert(typeof input.id === 'string' && ID.test(input.id), 'Некорректный ID кампании');
    const existing = db.prepare('SELECT * FROM campaigns WHERE id=?').get(input.id);
    if (existing) { assert(existing.owner === req.user, 'ID занят', 409); return res.json(existing); }
    assert(typeof (input.description ?? '') === 'string' && (input.description ?? '').length <= 4000);
    assert(db.prepare('SELECT count(*) AS n FROM campaigns WHERE owner=?').get(req.user).n < 100, 'Допускается до 100 кампаний');
    db.prepare('INSERT INTO campaigns(id,owner,name,description,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(input.id, req.user, name(input.name), input.description || '', now(), now());
    res.status(201).json(db.prepare('SELECT * FROM campaigns WHERE id=?').get(input.id));
  });
  const own = express.Router({ mergeParams: true });
  api.use('/c/:cid', auth, campaign, own);
  own.get('/', (req, res) => res.json({ campaign: req.campaign, files: fileMetadata(req.campaign.id).map(unpack).map(summary) }));
  own.patch('/', (req, res) => {
    assert(req.body.revision === req.campaign.revision, 'Кампания изменена в другом окне. Обновите страницу.', 409);
    assert(typeof req.body.description === 'string' && req.body.description.length <= 4000);
    db.prepare('UPDATE campaigns SET name=?,description=?,revision=revision+1,updated_at=? WHERE id=?').run(name(req.body.name), req.body.description, now(), req.campaign.id);
    res.json(db.prepare('SELECT * FROM campaigns WHERE id=?').get(req.campaign.id));
  });
  own.post('/files', (req, res) => res.status(201).json(transaction(db, () => insertFile(req.campaign.id, req.body))));
  own.get('/files/:fid', (req, res) => res.json(unpack(fileRow(req.campaign.id, req.params.fid))));
  own.put('/files/:fid', (req, res) => res.json(transaction(db, () => {
    const row = fileRow(req.campaign.id, req.params.fid);
    assert(req.body.revision === row.revision, 'Файл изменён в другом окне. Ваш черновик сохранён; загрузите актуальную версию.', 409);
    assert(req.body.parent_id == null || typeof req.body.parent_id === 'string', 'Некорректная папка');
    checkParent(req.campaign.id, req.body.parent_id, row.id);
    if (row.page_type) assert(req.body.kind === row.page_type && typeof req.body.hidden === 'boolean', 'Укажите тип и видимость файла');
    const nextContent = row.page_type
      ? checkedContent(req.campaign.id, row.page_type, req.body.content, unpack(row).content)
      : content(row.kind, req.body.content);
    saveVersion(row);
    db.prepare('UPDATE files SET name=?,icon=?,parent_id=?,hidden=?,content=?,revision=revision+1,updated_at=? WHERE id=?')
      .run(name(req.body.name), icon(req.body.icon === undefined ? row.icon : req.body.icon), req.body.parent_id || null, req.body.hidden ? 1 : 0, JSON.stringify(nextContent), now(), row.id);
    db.prepare('UPDATE campaigns SET updated_at=? WHERE id=?').run(now(), req.campaign.id);
    return unpack(fileRow(req.campaign.id, row.id));
  })));
  own.delete('/files/:fid', (req, res) => {
    transaction(db, () => {
      const row = fileRow(req.campaign.id, req.params.fid);
      assert(req.body.revision === row.revision, 'Файл изменён в другом окне', 409);
      assert(!db.prepare('SELECT 1 FROM files WHERE parent_id=? AND deleted=0').get(row.id), 'Сначала переместите или удалите содержимое папки');
      saveVersion(row);
      db.prepare('UPDATE files SET deleted=1,revision=revision+1,updated_at=? WHERE id=?').run(now(), row.id);
      revokeFileLinks(req.campaign.id, row.id);
    });
    res.status(204).end();
  });
  own.get('/files/:fid/versions', (req, res) => {
    fileRow(req.campaign.id, req.params.fid);
    res.json(db.prepare('SELECT revision,created_at FROM versions WHERE file_id=? ORDER BY revision DESC LIMIT 50').all(req.params.fid));
  });
  own.get('/files/:fid/versions/:revision', (req, res) => {
    fileRow(req.campaign.id, req.params.fid);
    const row = db.prepare('SELECT snapshot FROM versions WHERE file_id=? AND revision=?').get(req.params.fid, Number(req.params.revision));
    assert(row, 'Версия не найдена', 404); res.json(JSON.parse(row.snapshot));
  });
  function revokeFileLinks(cid, fid) {
    db.prepare(`DELETE FROM shares WHERE campaign_id=? AND (file_id IN (?,?)
      OR token_hash IN (SELECT token_hash FROM share_fog WHERE map_id=?))`).run(cid, fid, FOG_PREFIX + fid, fid);
  }
  function issueShare(cid, body, personal) {
    assert(body && typeof body === 'object' && !Array.isArray(body));
    const fid = body.file_id ?? null;
    assert((!personal && fid === null) || (typeof fid === 'string' && ID.test(fid)), 'Укажите файл или всю кампанию');
    let cells;
    if (fid) {
      const file = fileRow(cid, fid);
      const visible = new Set(visibleFiles(fileMetadata(cid)).map(row => row.id));
      assert(file.kind !== 'folder' && visible.has(fid), 'Скрытые файлы, шаблоны и папки нельзя открыть по отдельной ссылке');
      if (personal) {
        assert(typeof body.map_id === 'string' && ID.test(body.map_id) && visible.has(body.map_id), 'Укажите открытую карту кампании');
        const map = fileRow(cid, body.map_id);
        assert(map.kind === 'map' && (fid === map.id || (file.page_type === 'session' &&
          unpack(file).content.links.some(link => link.id === map.id && link.role === 'map' && link.shared === true))),
          'Выберите карту или откройте её игрокам в материалах сессии');
        assert(map.revision === body.revision, 'Карта изменилась. Обновите карту перед созданием ссылки.', 409);
        cells = fogCells(body.cells);
        assert(cells.length > 0, 'Укажите участки, которые нужно скрыть');
      }
    }
    if (!personal) assert(!('map_id' in body || 'cells' in body), 'Для персонального тумана нужна отдельная ссылка');
    const token = randomBytes(32).toString('base64url');
    const hash = digest(token);
    db.prepare('INSERT INTO shares(token_hash,campaign_id,file_id,created_at) VALUES(?,?,?,?)').run(hash, cid, personal ? FOG_PREFIX + fid : fid, now());
    if (personal) db.prepare('INSERT INTO share_fog(token_hash,map_id,cells) VALUES(?,?,?)').run(hash, body.map_id, JSON.stringify(cells));
    return { token, file_id: fid };
  }
  // Deliberately separate path. A previous server returns 404 rather than
  // accepting the body and creating an unrestricted link.
  own.post('/shares/fog', (req, res) => res.status(201).json(transaction(db, () => issueShare(req.campaign.id, req.body, true))));
  own.post('/shares', (req, res) => res.status(201).json(transaction(db, () => issueShare(req.campaign.id, req.body, false))));
  own.delete('/shares', (req, res) => {
    assert(req.body.file_id == null || (typeof req.body.file_id === 'string' && ID.test(req.body.file_id)), 'Укажите файл или всю кампанию');
    if (req.body.file_id) revokeFileLinks(req.campaign.id, req.body.file_id);
    else db.prepare('DELETE FROM shares WHERE campaign_id=?').run(req.campaign.id);
    res.status(204).end();
  });

  function upload(req, res, next) {
    quota?.check(1);
    const fileSize = Math.min(MAX_UPLOAD, quota?.remaining ?? MAX_UPLOAD);
    // Busboy emits "limit" on equality. Let the last permitted byte through.
    multer({ dest: temporary, limits: { fileSize: fileSize + 1, files: 1, fields: 5, fieldSize: 500 } }).single('file')(req, res,
      error => next(error?.code === 'LIMIT_FILE_SIZE' && fileSize < MAX_UPLOAD ? problem(413, 'Общее хранилище кампаний заполнено') : error));
  }
  own.post('/upload', upload, async (req, res) => {
    assert(req.file, 'Выберите файл');
    let blobDirectory;
    try {
      const kind = req.body.kind;
      assert(['map', 'asset', 'page', 'template'].includes(kind), 'Неизвестный тип загрузки');
      if (kind === 'page' || kind === 'template') {
        assert(req.file.size <= 1_000_000 && /\.md$/i.test(req.file.originalname), 'Статья должна быть в формате .md, до 1 МБ');
        const markdown = await readFile(req.file.path, 'utf8');
        assert(!markdown.includes('\0') && !markdown.includes('\uFFFD'), 'Нужен текстовый Markdown в UTF-8');
        const file = transaction(db, () => insertFile(req.campaign.id, { id: randomUUID(), kind, name: req.body.name || req.file.originalname.replace(/\.md$/i, ''), parent_id: req.body.parent_id, content: { markdown } }));
        return res.status(201).json(file);
      }
      // Signature detection; never serve HTML/SVG/scripts under a claimed image MIME.
      const handle = await import('node:fs/promises').then(fs => fs.open(req.file.path, 'r'));
      const signature = Buffer.alloc(16); await handle.read(signature, 0, 16, 0); await handle.close();
      let mime = signature.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? 'image/png'
        : signature[0] === 255 && signature[1] === 216 && signature[2] === 255 ? 'image/jpeg'
        : /^GIF8[79]a/.test(signature.toString('ascii')) ? 'image/gif'
        : signature.toString('ascii', 0, 4) === 'RIFF' && signature.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp'
        : signature.toString('ascii', 0, 5) === '%PDF-' ? 'application/pdf'
        : signature.toString('ascii', 4, 8) === 'ftyp' ? 'video/mp4'
        : signature.toString('ascii', 0, 3) === 'ID3' || (signature[0] === 255 && (signature[1] & 224) === 224) ? 'audio/mpeg' : null;
      assert(mime, 'Поддерживаются PNG, JPG, WebP, GIF, PDF, MP4 и MP3');
      quota?.check(req.file.size);
      assert(kind !== 'map' || ['image/png', 'image/jpeg'].includes(mime), 'Для карты нужен PNG или JPG');
      const blob = randomUUID(); blobDirectory = join(uploads, blob);
      await mkdir(blobDirectory);
      const original = join(blobDirectory, 'original'); await rename(req.file.path, original);
      let width = null, height = null;
      if (mime.startsWith('image/')) {
        const image = sharp(original, { limitInputPixels: 8192 * 8192 });
        const metadata = await image.metadata();
        width = metadata.width; height = metadata.height;
        assert(width <= 8192 && height <= 8192, 'Максимальный размер изображения — 8192 × 8192');
        if (kind === 'map') {
          // Normalize EXIF once so pin coordinates and tiles use the same orientation.
          const normalized = join(blobDirectory, 'normalized.png');
          const info = await image.rotate().png().toFile(normalized);
          width = info.width; height = info.height;
          await sharp(normalized).jpeg({ quality: 85 }).tile({ size: 512, overlap: 0, layout: 'dz', depth: 'onepixel' }).toFile(join(blobDirectory, 'map'));
          await sharp(normalized).resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true }).webp().toFile(join(blobDirectory, 'preview.webp'));
          await rm(normalized);
        } else await image.rotate().resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true }).webp().toFile(join(blobDirectory, 'preview.webp'));
      }
      const storedSize = quota ? await quota.measure(blobDirectory) : 0;
      const file = transaction(db, () => {
        quota?.check(storedSize);
        const used = db.prepare('SELECT COALESCE(SUM(size),0) AS total FROM files WHERE campaign_id=?').get(req.campaign.id).total;
        assert(used + req.file.size <= MAX_CAMPAIGN, 'Лимит хранилища кампании — 2 ГБ', 413);
        return insertFile(req.campaign.id, { id: randomUUID(), kind, name: req.body.name || req.file.originalname, parent_id: req.body.parent_id }, { blob, mime, width, height, size: req.file.size });
      });
      quota?.commit(storedSize);
      blobDirectory = null;
      res.status(201).json(file);
    } finally {
      await rm(req.file.path, { force: true });
      // Both paths were created under this service's private uploads root.
      if (blobDirectory) await rm(blobDirectory, { recursive: true, force: true });
    }
  });

  const sessions = guestSessions(db);
  api.post('/public/session', sessions.exchange);
  function resolveShare(req) {
    const shareHash = sessions.authenticate(req);
    const share = db.prepare('SELECT * FROM shares WHERE token_hash=?').get(shareHash);
    assert(share, 'Ссылка отозвана или не существует', 404);
    const mask = db.prepare('SELECT map_id,cells FROM share_fog WHERE token_hash=?').get(shareHash);
    if (share.file_id?.startsWith(FOG_PREFIX)) {
      share.file_id = share.file_id.slice(FOG_PREFIX.length);
      assert(mask && ID.test(share.file_id) && ID.test(mask.map_id), 'Приглашение недоступно', 404);
      mask.cells = fogCells(JSON.parse(mask.cells));
      assert(mask.cells.length, 'Приглашение недоступно', 404);
    } else assert(!mask, 'Приглашение недоступно', 404);
    const rows = visibleFiles(fileMetadata(share.campaign_id));
    const visible = new Set(rows.map(row => row.id));
    let files = rows.map(unpack);
    if (share.file_id) {
      assert(visible.has(share.file_id), 'Файл больше не доступен по ссылке', 404);
      const root = publicContent(unpack(fileRow(share.campaign_id, share.file_id)), visible);
      const embeds = embeddedIDs(root);
      // Session links are explicit, non-transitive grants. Recompute the scope
      // for every request so hiding a parent or withdrawing a link takes effect.
      const selected = new Set(root.content.links?.map(link => link.id));
      if (mask && root.id !== mask.map_id) {
        assert(root.kind === 'session', 'Приглашение недоступно', 404);
        if (!root.content.links.some(link => link.role === 'map' && link.id === mask.map_id)) selected.delete(mask.map_id);
      }
      files = files.filter(file => file.id === root.id || selected.has(file.id) ||
        (root.kind !== 'session' && file.kind === 'asset' && embeds.has(file.id)));
    }
    req.share = share; req.publicFiles = files; req.mask = mask;
  }
  const guest = express.Router({ mergeParams: true });
  api.use('/public/:guestID', (req, _res, next) => { resolveShare(req); next(); }, guest);
  guest.get('/', (req, res) => {
    const campaign = db.prepare('SELECT id,name,description FROM campaigns WHERE id=?').get(req.share.campaign_id);
    // File-only shares do not reveal a private campaign description or its tree.
    res.json({ campaign: req.share.file_id ? { id: campaign.id, name: 'Страница кампании', description: '' } : { ...campaign, description: stripSecrets(campaign.description) },
      files: req.publicFiles.map(file => ({ ...summary(file), parent_id: req.share.file_id ? null : file.parent_id })), file_id: req.share.file_id });
  });
  function sharedFile(req) {
    const file = req.publicFiles.find(file => file.id === req.params.fid);
    assert(file, 'Файл недоступен по этой ссылке', 404); return file;
  }
  // JSON, pin filtering, the download and all tile routes must agree about
  // the *same* effective mask. Never mutate the file or send the two layers.
  function guestRow(req) {
    sharedFile(req);
    const row = fileRow(req.share.campaign_id, req.params.fid);
    if (req.mask?.map_id !== row.id) return row;
    assert(row.kind === 'map', 'Карта недоступна', 404);
    const value = JSON.parse(row.content);
    value.fog = [...new Set([...(value.fog ?? []), ...req.mask.cells])].sort((a, b) => a - b);
    return { ...row, content: JSON.stringify(value) };
  }
  guest.get('/files/:fid', (req, res) => {
    const file = publicContent(unpack(guestRow(req)), new Set(req.publicFiles.map(file => file.id)));
    if (req.share.file_id) file.parent_id = null;
    res.json(file);
  });

  function sendMedia(req, res, file) {
    assert(file.blob && file.mime, 'У файла нет вложения', 404);
    const preview = req.query.preview === '1' && file.mime.startsWith('image/');
    const path = join(uploads, file.blob, preview ? 'preview.webp' : 'original');
    res.type(preview ? 'image/webp' : file.mime);
    if (req.query.download === '1') res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.sendFile(path, { cacheControl: false, acceptRanges: true });
  }
  function sendTile(req, res, file) {
    assert(file.kind === 'map' && file.blob, 'Карта не найдена', 404);
    const { level, x, y } = req.params;
    assert([level, x, y].every(v => /^\d{1,3}$/.test(v)), 'Тайл не найден', 404);
    const maximum = Math.ceil(Math.log2(Math.max(file.width, file.height)));
    const scale = 2 ** (Number(level) - maximum);
    assert(Number(level) <= maximum && Number(x) < Math.ceil(file.width * scale / 512) && Number(y) < Math.ceil(file.height * scale / 512), 'Тайл не найден', 404);
    res.type('image/jpeg').sendFile(join(uploads, file.blob, 'map_files', level, `${x}_${y}.jpeg`), { cacheControl: false });
  }
  own.get('/files/:fid/media', (req, res) => sendMedia(req, res, fileRow(req.campaign.id, req.params.fid)));
  guest.get('/files/:fid/media', async (req, res) => {
    const row = guestRow(req);
    if (row.kind === 'map' && unpack(row).content.fog?.length) {
      // Never send the original (including Range and download requests).
      const preview = await obscuredPreview(row);
      // The master could have changed the fog or revoked access during rendering.
      resolveShare(req);
      const fresh = guestRow(req);
      assert(fresh.revision === row.revision && fresh.content === row.content, 'Карта обновлена', 409);
      return res.type('image/webp').send(preview);
    }
    sendMedia(req, res, row);
  });
  own.get('/files/:fid/tiles/:level/:x/:y', (req, res) => sendTile(req, res, fileRow(req.campaign.id, req.params.fid)));
  guest.get('/files/:fid/tiles/:level/:x/:y', (req, res) => {
    const row = guestRow(req);
    assert(row.kind !== 'map' || !unpack(row).content.fog?.length, 'Тайл недоступен', 404);
    sendTile(req, res, row);
  });

  function dice(req, res, file, actor) {
    const { command_id, formula } = req.body;
    const shared = req.body.shared === true;
    assert(!shared || file.page_type === 'session' || file.kind === 'session', 'Общие броски доступны в сессии');
    assert(typeof command_id === 'string' && ID.test(command_id), 'Нужен ID команды');
    const result = transaction(db, () => {
      const prior = db.prepare('SELECT * FROM rolls WHERE command_id=? AND actor=?').get(command_id, actor);
      if (prior) {
        assert(prior.file_id === file.id && prior.formula === formula, 'ID команды уже использован для другого броска', 409);
        const receipt = JSON.parse(prior.result);
        assert(!!receipt.shared === shared, 'Нельзя изменить видимость состоявшегося броска', 409);
        return receipt;
      }
      const result = { ...roll(formula), command_id, created_at: now(), formula, shared, author: req.share ? 'player' : 'gm' };
      db.prepare('INSERT INTO rolls(command_id,actor,file_id,formula,result,created_at) VALUES(?,?,?,?,?,?)').run(command_id, actor, file.id, formula, JSON.stringify(result), result.created_at);
      return result;
    });
    res.json(result);
  }
  const rollRates = new Map();
  function limitRoll(req, _res, next) {
    const key = req.user || req.share.token_hash;
    const timestamp = Date.now();
    const window = rollRates.get(key) || { since: timestamp, n: 0 };
    if (timestamp - window.since > 60000) { window.since = timestamp; window.n = 0; }
    assert(++window.n <= 120, 'Слишком много бросков. Попробуйте через минуту.', 429);
    if (rollRates.size > 2000) rollRates.clear();
    rollRates.set(key, window); next();
  }
  own.post('/files/:fid/rolls', limitRoll, (req, res) => dice(req, res, fileRow(req.campaign.id, req.params.fid), req.user));
  guest.post('/files/:fid/rolls', limitRoll, (req, res) => dice(req, res, sharedFile(req), req.share.token_hash));
  own.get('/files/:fid/rolls', (req, res) => {
    const row = fileRow(req.campaign.id, req.params.fid);
    if (row.page_type === 'session') return res.json(sessionRolls(row.id, req.user));
    res.json(db.prepare('SELECT result FROM rolls WHERE file_id=? AND actor=? ORDER BY created_at DESC LIMIT 30').all(req.params.fid, req.user).map(row => JSON.parse(row.result)));
  });
  function sessionRolls(id, owner = null) {
    return db.prepare(`SELECT rowid, result FROM rolls WHERE file_id=? AND
      (actor=? OR json_extract(result,'$.shared')=1) ORDER BY created_at DESC, rowid DESC LIMIT 30`)
      .all(id, owner).map(row => {
        const { dice, total, formula, shared, author, created_at } = JSON.parse(row.result);
        return { dice, total, formula, shared, author, created_at, id: digest(id + ':' + row.rowid) };
      });
  }
  guest.get('/files/:fid/rolls', (req, res) => {
    const file = sharedFile(req);
    assert(file.kind === 'session', 'Общий журнал доступен только в сессии', 404);
    res.json(sessionRolls(file.id));
  });
  app.use((_req, res) => res.status(404).json({ error: 'Маршрут не найден' }));
  app.use((error, _req, res, _next) => {
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : error.status || (error instanceof multer.MulterError ? 400 : 500);
    if (status >= 500) console.error('Campaigns request failed', status);
    res.status(status).json({ error: error.code === 'LIMIT_FILE_SIZE' ? 'Максимальный размер файла — 128 МБ' : status >= 500 ? 'Сервис временно недоступен. Повторите запрос.' : error.message });
  });
  return { app, db, close: () => db.close() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const service = await createApp();
  const port = Number(process.env.PORT || 8090);
  const server = service.app.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`Campaigns listening on ${port}`));
  const stop = () => server.close(() => { service.close(); process.exit(0); });
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
