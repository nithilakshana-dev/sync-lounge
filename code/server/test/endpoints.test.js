import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';

process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
process.env.METERED_DOMAIN = '';
process.env.METERED_API_KEY = '';

const { server } = await import('../index.js');

before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function request(path, { method = 'GET', body } = {}) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        agent: false,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
      },
      (res) => {
        let responseBody = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { responseBody += chunk; });
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            body: JSON.parse(responseBody),
          });
        });
      }
    );
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

test('GET /health responds with a successful health status', async () => {
  const response = await request('/health');
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { status: 'ok' });
});

test('GET /api/turn-credentials returns configured provider ICE servers', async () => {
  const originalFetch = globalThis.fetch;
  process.env.METERED_DOMAIN = 'relay.example.test';
  process.env.METERED_API_KEY = 'test-api-key';
  globalThis.fetch = async (url, options) => {
    assert.equal(
      url,
      'https://relay.example.test/api/v1/turn/credentials?apiKey=test-api-key'
    );
    assert.ok(options.signal instanceof AbortSignal);
    return {
      ok: true,
      json: async () => ({
        iceServers: [{ urls: 'turn:relay.example.test', username: 'ephemeral', credential: 'ephemeral' }],
      }),
    };
  };

  try {
    const response = await request('/api/turn-credentials');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.iceServers, [
      { urls: 'turn:relay.example.test', username: 'ephemeral', credential: 'ephemeral' },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    process.env.METERED_DOMAIN = '';
    process.env.METERED_API_KEY = '';
  }
});

test('GET /api/turn-credentials falls back to Google STUN when providers fail', async () => {
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  globalThis.fetch = async (url, options) => {
    providerCalls += 1;
    assert.equal(
      url,
      'https://openrelay.metered.ca/api/v1/turn/credentials?apiKey=openrelayproject'
    );
    assert.ok(options.signal instanceof AbortSignal);
    throw new Error('test provider unavailable');
  };

  try {
    const response = await request('/api/turn-credentials');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.iceServers, [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ]);
    assert.equal(providerCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('invalid auth input returns a structured client error', async () => {
  const response = await request('/api/auth/register', {
    method: 'POST',
    body: { username: 'a', password: 'short' },
  });
  assert.equal(response.status, 400);
  assert.equal(typeof response.body.error, 'string');
});
