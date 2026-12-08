import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, unknown>();
const encryptedKeys = new Set<string>();
vi.mock('../kv', () => ({
  kvGet: vi.fn(async (k: string) => store.get(k)),
  kvSet: vi.fn(async (k: string, v: unknown, o?: { encrypted?: boolean }) => {
    store.set(k, v);
    if (o?.encrypted) encryptedKeys.add(k);
  }),
}));

const { __resetAuthState, billingFetch, ensureBillingToken, saveBillingCredential, KV_CLIENT_BASIC, KV_TOKEN_EXPIRES_AT } =
  await import('./auth');

const API = 'https://main-org.cribl.cloud/api/v1';
const ENDPOINT = `${API}/endpoints/billing-token`;
const refreshed = (hours = 24) =>
  new Response(JSON.stringify({ ok: true, refreshed: true, expiresAt: new Date(Date.now() + hours * 3_600_000).toISOString() }), { status: 200 });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  store.clear();
  encryptedKeys.clear();
  __resetAuthState();
  vi.stubEnv('DEV', false);
  vi.stubGlobal('window', { CRIBL_API_URL: API });
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('billing auth (frontend)', () => {
  it('stores only the Basic-encoded credential, encrypted', async () => {
    await saveBillingCredential(' my-id ', ' my-secret ');
    expect(store.get(KV_CLIENT_BASIC)).toBe(btoa('my-id:my-secret'));
    expect(encryptedKeys.has(KV_CLIENT_BASIC)).toBe(true);
  });

  it('asks the backend endpoint for a refresh and never calls the token service itself', async () => {
    fetchMock.mockResolvedValueOnce(refreshed());
    await ensureBillingToken();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(ENDPOINT);
    expect(JSON.parse(init.body)).toEqual({ force: false });
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('login.cribl.cloud'))).toBe(false);
  });

  it('reuses a valid token without calling the backend', async () => {
    store.set(KV_TOKEN_EXPIRES_AT, new Date(Date.now() + 3_600_000).toISOString());
    await ensureBillingToken();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refreshes a token that is about to expire', async () => {
    store.set(KV_TOKEN_EXPIRES_AT, new Date(Date.now() + 60_000).toISOString());
    fetchMock.mockResolvedValueOnce(refreshed());
    await ensureBillingToken();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shares one refresh between concurrent callers', async () => {
    fetchMock.mockResolvedValueOnce(refreshed());
    await Promise.all([ensureBillingToken(), ensureBillingToken(), ensureBillingToken()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces the backend error message', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: 'An administrator needs to re-enter it in Settings.' }), { status: 401 }));
    await expect(ensureBillingToken()).rejects.toThrow(/administrator/);
  });

  it('forces one refresh and retries a billing call after a 401', async () => {
    store.set(KV_TOKEN_EXPIRES_AT, new Date(Date.now() + 3_600_000).toISOString());
    fetchMock
      .mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockResolvedValueOnce(refreshed())
      .mockResolvedValueOnce(new Response('{"items":[],"count":0}', { status: 200 }));
    const res = await billingFetch('https://gateway.cribl.cloud/v1/organizations/o/billing/credits/timeseries');
    expect(res.status).toBe(200);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ force: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('skips app-side auth in plain dev outside Cribl, where the Vite server authenticates', async () => {
    vi.stubEnv('DEV', true);
    vi.stubGlobal('window', {});
    await ensureBillingToken();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
