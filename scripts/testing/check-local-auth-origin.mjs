// Exercise the live local preview without credentials or requests to an OAuth provider.
import assert from 'node:assert/strict';

const canonical = 'http://localhost:3001';
const preview = new URL(process.argv[2] ?? canonical);
assert.ok(preview.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(preview.hostname)
  && !preview.username && !preview.password, 'Expected a local preview URL');

async function request(url, options = {}) {
  const response = await fetch(url, {...options, redirect: 'manual', signal: AbortSignal.timeout(5000)});
  if (response.status === 429) {
    const delay = response.headers.get('retry-after');
    throw Error('Rate limit for ' + new URL(url).pathname + '. '
      + (delay ? 'Retry in ' + delay + ' seconds.' : 'Wait for the limit to reset.'));
  }
  return response;
}

const loginPath = '/login?from=%2Fhandouts';
const html = {headers: {Accept: 'text/html'}};
for (const origin of new Set([preview.origin, 'http://127.0.0.1:3001', canonical])) {
  const response = await request(origin + loginPath, html);
  if (origin === canonical) {
    assert.equal(response.status, 200, 'Canonical login must load');
    assert.match(response.headers.get('content-type') ?? '', /text\/html/);
  } else {
    assert.equal(response.status, 307, 'Preview must redirect before rendering the login form');
    assert.equal(response.headers.get('location'), canonical + loginPath);
  }
}

// Check the login CORS policy without spending a password attempt.
const cors = await request(canonical + '/api/auth/login', {
  method: 'OPTIONS', headers: {Origin: canonical, 'Access-Control-Request-Method': 'POST'},
});
assert.equal(cors.status, 204);
assert.equal(cors.headers.get('access-control-allow-origin'), canonical);
const providers = await request(canonical + '/api/auth/oauth/providers', {headers: {Origin: canonical}});
assert.equal(providers.status, 200);
const {providers: configured} = await providers.json();
if (configured.some(p => p.enabled)) {
  // Exchange has its own exact-origin check; empty input should reach validation.
  const exchange = await request(canonical + '/api/auth/oauth/exchange', {
    method: 'POST', headers: {Origin: canonical, 'Content-Type': 'application/json'}, body: '{}',
  });
  assert.equal(exchange.status, 400, 'OAuth exchange did not reach input validation');
}
for (const {id, enabled} of configured) {
  if (!enabled) continue;
  const response = await request(canonical + '/api/auth/oauth/' + encodeURIComponent(id) + '/callback');
  assert.equal(response.status, 303);
  assert.ok(response.headers.get('location')?.startsWith(canonical + '/login#oauth_error='),
    id + ' must return to the origin holding the login proof');
}
console.log('Local login routing and API origin checks passed. Enabled OAuth callbacks checked: '
  + configured.filter(p => p.enabled).length);
