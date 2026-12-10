import { beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshToken } from './billingToken';

const ctx = { appId: 'finops-chargeback' };
const KV = '/api/v1/a/finops-chargeback/kvstore';

let kv: Map<string, { value: string; encrypted: boolean }>;
let calls: Array<{ url: string; init?: RequestInit }>;
let tokenStatus = 200;

function fakeFetch(): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === 'https://login.cribl.cloud/oauth/token' || url === 'https://login.cribl-staging.cloud/oauth/token') {
      if (tokenStatus !== 200) return new Response('{"error":"access_denied"}', { status: tokenStatus });
      return new Response(JSON.stringify({ access_token: 'secret-token', expires_in: 86400 }), { status: 200 });
    }
    if (url.startsWith(KV)) {
      const [path, query] = url.slice(KV.length + 1).split('?');
      const key = decodeURIComponent(path);
      if (init?.method === 'PUT') {
        kv.set(key, { value: String(init.body), encrypted: query === 'encrypted=true' });
        return new Response('', { status: 200 });
      }
      const entry = kv.get(key);
      return entry ? new Response(entry.value, { status: 200 }) : new Response('', { status: 404 });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;
}

const post = (body?: unknown) =>
  new Request('https://example.invalid/endpoints/billing-token', { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(() => {
  kv = new Map();
  calls = [];
  tokenStatus = 200;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('billing-token endpoint', () => {
  it('fetches a token with no credentials in the request and stores it encrypted', async () => {
    const res = await refreshToken(post(), ctx, fakeFetch());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, refreshed: true });
    expect(JSON.stringify(body)).not.toContain('secret-token');

    const tokenCall = calls.find((c) => c.url.includes('oauth/token'))!;
    expect(JSON.parse(String(tokenCall.init?.body))).toEqual({ grant_type: 'client_credentials', audience: 'https://api.cribl.cloud' });
    expect(new Headers(tokenCall.init?.headers).get('authorization')).toBeNull();

    expect(kv.get('billingToken')).toEqual({ value: 'secret-token', encrypted: true });
    expect(kv.get('billingTokenExpiresAt')?.encrypted).toBe(false);
  });

  it('skips the refresh while the stored token has plenty of time left (scheduled call)', async () => {
    kv.set('billingTokenExpiresAt', { value: JSON.stringify(new Date(Date.now() + 10 * 3_600_000).toISOString()), encrypted: false });
    const res = await refreshToken(post(), ctx, fakeFetch());
    expect(await res.json()).toMatchObject({ ok: true, refreshed: false });
    expect(calls.some((c) => c.url.includes('oauth/token'))).toBe(false);
  });

  it('refreshes anyway when forced', async () => {
    kv.set('billingTokenExpiresAt', { value: JSON.stringify(new Date(Date.now() + 10 * 3_600_000).toISOString()), encrypted: false });
    const res = await refreshToken(post({ force: true }), ctx, fakeFetch());
    expect(await res.json()).toMatchObject({ refreshed: true });
  });

  it('reports a rejected credential as an admin action', async () => {
    tokenStatus = 401;
    const res = await refreshToken(post(), ctx, fakeFetch());
    expect(res.status).toBe(401);
    expect((await res.json()).error).toMatch(/administrator/);
    expect(kv.has('billingToken')).toBe(false);
  });

  it('uses staging hosts and staging KV keys when asked for staging', async () => {
    const res = await refreshToken(post({ env: 'staging' }), ctx, fakeFetch());
    expect(await res.json()).toMatchObject({ ok: true, env: 'staging', refreshed: true });
    const tokenCall = calls.find((c) => c.url.includes('oauth/token'))!;
    expect(tokenCall.url).toBe('https://login.cribl-staging.cloud/oauth/token');
    expect(JSON.parse(String(tokenCall.init?.body)).audience).toBe('https://api.cribl-staging.cloud');
    expect(kv.get('billingTokenStaging')).toEqual({ value: 'secret-token', encrypted: true });
    expect(kv.has('billingToken')).toBe(false);
  });

  it('scheduled calls (no env in body) follow the environment saved in the app config', async () => {
    kv.set('chargeback/config', { value: JSON.stringify({ version: 1, cloudEnv: 'staging' }), encrypted: false });
    const res = await refreshToken(post({ scheduleId: 'billing-token-refresh' }), ctx, fakeFetch());
    expect(await res.json()).toMatchObject({ ok: true, env: 'staging' });
    expect(kv.has('billingTokenStaging')).toBe(true);
  });

  it('rejects an unknown environment without calling the token service', async () => {
    const res = await refreshToken(post({ env: 'dev' }), ctx, fakeFetch());
    expect(res.status).toBe(400);
    expect(calls.some((c) => c.url.includes('oauth/token'))).toBe(false);
  });
});
