import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {localConfig} from './start-local.mjs';

const password = '@'+randomUUID();
function fixtureURL(address, secret=password) {
  const url = new URL(address);
  url.username = 'test';
  url.password = secret;
  return url.href;
}
const settings = {DATABASE_URL: fixtureURL('postgresql://localhost:5434/default?sslmode=disable'),
  RULES_WORKER_TOKEN: 'a'.repeat(32), JWT_SECRET: 'b'.repeat(32)};

test('one local API origin and database, even if a production dotenv is present', () => {
  const {api, pg} = localConfig({...settings, OAUTH_GOOGLE_CLIENT_ID: 'local-id'}, 'dev_copy', {
    DATABASE_URL: 'postgresql://remote.example/site', OAUTH_GOOGLE_CLIENT_ID: 'other-id',
    OAUTH_YANDEX_CLIENT_ID: 'fallback-id', OAUTH_GOOGLE_REDIRECT_URI: 'https://remote.example/callback',
    CORS_ALLOWED_ORIGINS: '*', OAUTH_FRONTEND_ORIGIN: 'https://remote.example', OPENAI_API_KEY: 'never-use'});
  const url = new URL(api.DATABASE_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.port, '5434');
  assert.equal(pg.PGPORT, url.port);
  assert.equal(pg.PGDATABASE, 'dev_copy');
  assert.equal('/' + pg.PGDATABASE, url.pathname);
  assert.equal(pg.PGPASSWORD, password);
  assert.equal(api.CORS_ALLOWED_ORIGINS, 'http://localhost:3001');
  assert.equal(api.OAUTH_FRONTEND_ORIGIN, api.CORS_ALLOWED_ORIGINS);
  assert.equal(api.OAUTH_GOOGLE_REDIRECT_URI, 'http://localhost:8080/api/auth/oauth/google/callback');
  assert.equal(api.OAUTH_YANDEX_REDIRECT_URI, 'http://localhost:8080/api/auth/oauth/yandex/callback');
  assert.equal(api.OAUTH_GOOGLE_CLIENT_ID, 'local-id');
  assert.equal(api.OAUTH_YANDEX_CLIENT_ID, 'fallback-id');
  assert.equal(api.OPENAI_API_KEY, undefined);
  assert.equal(api.RULES_WORKER_URL, 'http://127.0.0.1:8090');
});

test('rejects remote hosts, injected keyword fields, invalid names and malformed secrets', () => {
  for (const DATABASE_URL of ['not-a-url', fixtureURL('postgres://remote.example:5434/db'),
    fixtureURL('postgres://127.0.0.1:5434/db?host=remote'), fixtureURL('postgres://127.0.0.1/db'),
    fixtureURL('postgres://localhost:5434/db', password+' host=remote'), fixtureURL('https://localhost:5434/db')]) {
    assert.throws(() => localConfig({...settings, DATABASE_URL}, 'test'), error => !error.message.includes(DATABASE_URL));
  }
  for (const name of ['', 'a?host=remote', 'a;drop', 'a'.repeat(64)]) {
    assert.throws(() => localConfig(settings, name), /database name/);
  }
  assert.throws(() => localConfig({...settings, RULES_WORKER_TOKEN: 'short'}, 'test'), /RULES_WORKER_TOKEN/);
});
