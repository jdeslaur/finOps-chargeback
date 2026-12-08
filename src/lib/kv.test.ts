import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { kvGet, kvSet } from './kv';

const API = 'https://main-org.cribl.cloud/api/v1';
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async () => new Response('', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('window', { CRIBL_API_URL: API });
});

afterEach(() => vi.unstubAllGlobals());

describe('kv', () => {
  it('writes secrets with encrypted=true and as the raw string', async () => {
    await kvSet('billingToken', 'abc', { encrypted: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${API}/kvstore/billingToken?encrypted=true`);
    expect(init.method).toBe('PUT');
    expect(init.body).toBe('abc');
  });

  it('writes plain values as JSON without the encrypted flag', async () => {
    await kvSet('chargeback/config', { a: 1 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${API}/kvstore/chargeback/config`);
    expect(init.body).toBe('{"a":1}');
  });

  it('treats 404 as missing and explains permission errors', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 404 }));
    expect(await kvGet('nope')).toBeUndefined();
    fetchMock.mockResolvedValueOnce(new Response('', { status: 403 }));
    await expect(kvGet('chargeback/config')).rejects.toThrow(/Ask a Cribl administrator/);
  });
});
