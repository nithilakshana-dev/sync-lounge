import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordClientTelemetry, requestJson } from './api';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('client telemetry', () => {
  it('only emits allowlisted fields and classifies failures without raw messages', () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const record = recordClientTelemetry('api.request', {
      context: 'search',
      durationMs: 42.6,
      outcome: 'failure',
      status: 503,
      error: new Error('api_key=private-value'),
      url: 'https://example.test/?token=private-value',
    });

    expect(record).toMatchObject({
      event: 'api.request',
      context: 'search',
      durationMs: 43,
      outcome: 'failure',
      status: 503,
      reason: 'http_5xx',
    });
    expect(log.mock.calls[0][1]).not.toContain('private-value');
    expect(log.mock.calls[0][1]).not.toContain('example.test');
  });

  it('tracks API latency and failed searches with a sanitized reason', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: 'password=must-not-be-logged' }),
    })));

    await expect(
      requestJson('https://api.test/api/users/search?q=private-query', {}, {
        context: 'search',
      })
    ).rejects.toMatchObject({ status: 503 });

    const records = log.mock.calls
      .filter(([prefix]) => prefix === '[SyncLounge:telemetry]')
      .map(([, value]) => JSON.parse(value));
    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({
        event: 'api.request',
        context: 'search',
        outcome: 'failure',
        status: 503,
        reason: 'http_5xx',
      }),
      expect.objectContaining({
        event: 'search.failed',
        context: 'search',
        outcome: 'failure',
        status: 503,
      }),
    ]));
    expect(log.mock.calls.flat().join(' ')).not.toContain('private-query');
    expect(log.mock.calls.flat().join(' ')).not.toContain('must-not-be-logged');
  });
});
