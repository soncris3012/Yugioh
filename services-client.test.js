import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureUserProfileRecord, translateAuthError } from './services/supabase-client.js';
import { clearCloudOverrides, getCloudConfig, saveCloudConfig } from './services/config.js';
import cardArtHandler from './api/card-art.js';

test('translateAuthError localizes Supabase auth, SMTP, and rate-limit errors', () => {
  assert.match(translateAuthError('Invalid login credentials'), /chưa đúng/);
  assert.match(translateAuthError('Email not confirmed'), /Confirm email/);
  assert.match(translateAuthError('User already registered'), /đã được đăng ký/);
  assert.match(translateAuthError('Password should be at least 6 characters'), /tối thiểu 6/);
  assert.match(translateAuthError('email rate limit exceeded'), /quá nhanh/);
  assert.match(translateAuthError('Error sending confirmation email'), /tắt Confirm email/);
  assert.match(translateAuthError('Unable to validate email address: invalid format'), /không hợp lệ/);
});

test('ensureUserProfileRecord handles short names and unique username collision retry', async () => {
  const seenUpserts = [];
  const mockSb = {
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: null, error: null }; },
        upsert(payload) {
          seenUpserts.push(payload.username);
          return {
            select() { return this; },
            async single() {
              if (seenUpserts.length === 1) {
                return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
              }
              return { data: { id: payload.id, username: payload.username, elo: 1000, wins: 0, losses: 0 }, error: null };
            }
          };
        }
      };
    }
  };

  const created = await ensureUserProfileRecord(mockSb, {
    id: 'abcdef12-3456-7890-abcd-ef1234567890',
    email: 'a@example.com',
    user_metadata: { username: 'X' }
  });
  assert.equal(seenUpserts[0], 'Duelist');
  assert.equal(seenUpserts[1], 'Duelist_abcde');
  assert.equal(created.username, 'Duelist_abcde');
});

test('services/config normalizes trailing slashes and saves overrides cleanly', () => {
  const prevStorage = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k)
  };
  try {
    const saved = saveCloudConfig({
      supabaseUrl: ' https://demo.supabase.co/// ',
      supabaseKey: ' sb_publishable_123 ',
      pvpServerUrl: 'https://pvp.example.com/'
    });
    assert.deepEqual(saved, {
      supabaseUrl: 'https://demo.supabase.co',
      supabaseKey: 'sb_publishable_123',
      pvpServerUrl: 'https://pvp.example.com'
    });
    const cleared = clearCloudOverrides();
    assert.equal(cleared.supabaseUrl, '');
    assert.equal(getCloudConfig().pvpServerUrl, '');
  } finally {
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
  }
});

test('api/card-art validates card ids and proxies artwork with CORS and cache headers', async () => {
  const makeRes = () => ({
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    end(chunk) { this.body = chunk; }
  });

  const badRes = makeRes();
  await cardArtHandler({ url: '/api/card-art?id=abc' }, badRes);
  assert.equal(badRes.statusCode, 400);

  const prevFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'image/jpeg' }),
      async arrayBuffer() { return Uint8Array.from([1, 2, 3, 4]).buffer; }
    });
    const okRes = makeRes();
    await cardArtHandler({ url: '/api/card-art?id=46986414' }, okRes);
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.headers['Access-Control-Allow-Origin'], '*');
    assert.match(okRes.headers['Cache-Control'], /immutable/);
    assert.equal(okRes.body.length, 4);

    globalThis.fetch = async () => ({ ok: false, status: 404 });
    const notFoundRes = makeRes();
    await cardArtHandler({ url: '/api/card-art?id=99999999' }, notFoundRes);
    assert.equal(notFoundRes.statusCode, 404);
  } finally {
    globalThis.fetch = prevFetch;
  }
});
