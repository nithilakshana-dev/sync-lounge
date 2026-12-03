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

test('registration and login complete against an isolated Supabase REST fixture', async () => {
  const originalFetch = globalThis.fetch;
  const users = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    if (url.pathname !== '/rest/v1/users') return originalFetch(input, options);

    if (options.method === 'POST') {
      const [created] = JSON.parse(options.body);
      const user = {
        id: 'qa-auth-integration-user',
        ...created,
        bio: '',
        created_at: new Date().toISOString(),
      };
      users.push(user);
      const selected = {
        id: user.id,
        username: user.username,
        tag_code: user.tag_code,
        full_handle: user.full_handle,
        bio: user.bio,
        theme: user.theme,
        is_guest: user.is_guest,
        created_at: user.created_at,
      };
      return new Response(JSON.stringify(selected), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }

    const filter = url.searchParams.get('username') || '';
    const username = filter.replace(/^ilike\./, '').replace(/\*$/g, '').toLowerCase();
    const matches = users.filter((user) => user.username.toLowerCase() === username);
    return new Response(JSON.stringify(matches), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const registered = await request('/api/auth/register', {
      method: 'POST',
      body: { username: 'IntegrationUser', password: 'secure-password' },
    });
    assert.equal(registered.status, 201);
    assert.equal(registered.body.username, 'IntegrationUser');
    assert.equal('password_hash' in registered.body, false);

    const loggedIn = await request('/api/auth/login', {
      method: 'POST',
      body: { username: 'integrationuser', password: 'secure-password' },
    });
    assert.equal(loggedIn.status, 200);
    assert.equal(loggedIn.body.id, registered.body.id);
    assert.equal('password_hash' in loggedIn.body, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('API telemetry records latency and failed searches without query data', async () => {
  const originalInfo = console.info;
  const entries = [];
  console.info = (...args) => entries.push(args);

  try {
    const response = await request('/api/users/search?handle=x&token=private-query');
    assert.equal(response.status, 400);
    const records = entries
      .filter(([prefix]) => prefix === '[SyncLounge:telemetry]')
      .map(([, value]) => JSON.parse(value));
    assert.ok(records.some((record) =>
      record.event === 'api.request' &&
      record.context === 'search' &&
      Number.isFinite(record.durationMs) &&
      record.outcome === 'failure'
    ));
    assert.ok(records.some((record) => record.event === 'search.failed'));
    assert.ok(!JSON.stringify(records).includes('private-query'));
  } finally {
    console.info = originalInfo;
  }
});
