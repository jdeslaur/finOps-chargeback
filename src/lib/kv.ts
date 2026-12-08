import { getCriblApiUrl } from './env';

/**
 * App-scoped KV store. Inside Cribl (installed or Live Preview), `CRIBL_API_URL + '/kvstore/...'`
 * is rewritten by the platform to this app's namespace and authenticated automatically.
 *
 * Browser storage is unavailable in the sandboxed iframe and must not hold app data, so the
 * localStorage fallback exists only for `npm run dev` opened directly (no platform globals).
 *
 * Secrets (credentials, tokens) MUST be written with `{ encrypted: true }`. Encrypted entries are
 * write-only from the browser — reads return a redacted placeholder — and are consumed only
 * server-side via `kv.<key>` expressions in config/proxies.yml.
 *
 * Plain values are stored as JSON strings.
 */

const LOCAL_PREFIX = 'finops-chargeback:kv:';

export class KvError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function kvUrl(key: string, encrypted = false): string | undefined {
  const base = getCriblApiUrl();
  if (!base) return undefined;
  const path = key.split('/').map(encodeURIComponent).join('/');
  return `${base}/kvstore/${path}${encrypted ? '?encrypted=true' : ''}`;
}

function devStorage(): Storage {
  if (!import.meta.env.DEV) {
    throw new KvError(0, 'The Cribl KV store is unavailable (CRIBL_API_URL is not set). Open this app from Cribl.');
  }
  return localStorage;
}

function describe(status: number, action: string, key: string): string {
  if (status === 401 || status === 403) {
    return `You don’t have permission to ${action} app settings ("${key}"). Ask a Cribl administrator to grant you access to this app.`;
  }
  return `Could not ${action} "${key}" in the app’s KV store (HTTP ${status}).`;
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const url = kvUrl(key);
  if (!url) {
    const raw = devStorage().getItem(LOCAL_PREFIX + key);
    return raw == null ? undefined : (JSON.parse(raw) as T);
  }
  const res = await fetch(url);
  if (res.status === 404) return undefined;
  if (!res.ok) throw new KvError(res.status, describe(res.status, 'read', key));
  const text = await res.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as unknown as T;
  }
}

export async function kvSet(key: string, value: unknown, options: { encrypted?: boolean } = {}): Promise<void> {
  // Secrets are stored as the raw string so `kv.<key>` injects them verbatim.
  const body = typeof value === 'string' ? value : JSON.stringify(value);
  const url = kvUrl(key, options.encrypted);
  if (!url) {
    // Dev-only fallback; never persist secrets in browser storage.
    if (!options.encrypted) devStorage().setItem(LOCAL_PREFIX + key, JSON.stringify(value));
    return;
  }
  const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body });
  if (!res.ok) throw new KvError(res.status, describe(res.status, 'save', key));
}
