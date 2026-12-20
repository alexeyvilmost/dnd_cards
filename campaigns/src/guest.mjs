import { createHash, randomBytes } from 'node:crypto';
import { assert } from './content.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const ttl = 15 * 60 * 1000;
const cookieName = 'campaigns_guest';

// Each invite has its own non-authorizing path, including for embedded images,
// downloads, PDF viewers and video range requests. The secret never goes in it.
export function guestSessions(db) {
  const active = new Map();
  function exchange(req, res) {
    const secret = req.get('Authorization')?.match(/^Bearer ([\w-]{43})$/)?.[1];
    assert(secret, 'Нужна ссылка приглашения', 401);
    const shareHash = digest(secret);
    assert(db.prepare('SELECT 1 FROM shares WHERE token_hash=?').get(shareHash), 'Приглашение недоступно', 404);
    const id = digest('guest-scope:' + secret).slice(0, 32);
    const cookie = randomBytes(32).toString('base64url');
    const expires = Date.now() + ttl;
    for (const [key, session] of active) {
      if (session.expires > Date.now() && active.size < 10000) break;
      active.delete(key);
    }
    active.set(digest(cookie), { id, shareHash, expires });
    res.cookie(cookieName, cookie, { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true',
      path: '/campaigns-api/public/' + id, maxAge: ttl });
    res.status(201).json({ id });
  }
  function authenticate(req) {
    assert(/^[a-f0-9]{32}$/.test(req.params.guestID), 'Ссылка недоступна', 404);
    const cookie = req.headers.cookie?.split(';').map(part => part.trim())
      .find(part => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    const session = cookie && active.get(digest(cookie));
    assert(session && session.id === req.params.guestID && session.expires > Date.now(), 'Повторно откройте приглашение', 401);
    if (req.method === 'POST') assert(req.get('X-Campaign-Guest') === '1', 'Недопустимый запрос', 403);
    return session.shareHash;
  }
  return { exchange, authenticate };
}
