import { getCriblApiUrl } from '../env';
import { kvGet, kvSet } from '../kv';

/**
 * Billing API auth, driven by the app's KV store and a backend endpoint.
 *
 * KV keys (flat names so proxies.yml can reference them as `kv.<name>`):
 * - billingClientBasic     ENCRYPTED. base64("clientId:clientSecret"). Written by Settings (or
 *                          seeded by an admin in App Settings > Key-Value Stores). Write-only from
 *                          the browser; proxies.yml injects it on login.cribl.cloud requests.
 * - billingToken           ENCRYPTED. Bearer token, written only by the `billing-token` backend
 *                          endpoint (backend/billingToken.ts) — never by or to the browser.
 *                          proxies.yml injects it on gateway.cribl.cloud requests.
 * - billingTokenExpiresAt  Plain ISO timestamp, written by the backend.
 * - billingClientUpdatedAt Plain ISO timestamp shown in Settings.
 *
 * The backend refreshes the token every 12 hours on a schedule. The UI asks it for a refresh only
 * when the token looks expired, after a credential change, or after a 401.
 */

export const KV_CLIENT_BASIC = 'billingClientBasic';
export const KV_TOKEN_EXPIRES_AT = 'billingTokenExpiresAt';
export const KV_CLIENT_UPDATED_AT = 'billingClientUpdatedAt';

/** Ask for a refresh this long before expiry so in-flight requests don't race the deadline. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export class BillingAuthError extends Error {}

/** In plain `npm run dev` the Vite server authenticates /gateway itself (see vite.config.ts). */
function serverHandlesAuth(): boolean {
  return import.meta.env.DEV && !getCriblApiUrl();
}

/** Save an API Credential. Only the encoded pair is stored, encrypted; it can't be read back. */
export async function saveBillingCredential(clientId: string, clientSecret: string): Promise<void> {
  const id = clientId.trim();
  const secret = clientSecret.trim();
  if (!id || !secret) throw new BillingAuthError('Client ID and Client Secret are both required.');
  await kvSet(KV_CLIENT_BASIC, btoa(`${id}:${secret}`), { encrypted: true });
  await kvSet(KV_CLIENT_UPDATED_AT, new Date().toISOString());
  cachedExpiry = 0;
}

export async function getCredentialUpdatedAt(): Promise<string | undefined> {
  return kvGet<string>(KV_CLIENT_UPDATED_AT);
}

let cachedExpiry = 0;
let inflight: Promise<void> | undefined;

async function requestRefresh(force: boolean): Promise<void> {
  const base = getCriblApiUrl();
  if (!base) throw new BillingAuthError('Open this app from Cribl to connect to the Billing API.');
  // Rewritten by the platform to /api/v1/a/<appId>/endpoints/billing-token.
  const res = await fetch(`${base}/endpoints/billing-token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ force }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; expiresAt?: string; error?: string };
  if (!res.ok || !body.ok) {
    throw new BillingAuthError(body.error ?? `Token refresh failed (HTTP ${res.status}).`);
  }
  const parsed = body.expiresAt ? Date.parse(body.expiresAt) : NaN;
  cachedExpiry = Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Make sure KV holds a usable bearer token. Concurrent callers share one refresh.
 * @param force refresh even if the stored token looks valid (e.g. after a 401 or a new credential)
 */
export async function ensureBillingToken(force = false): Promise<void> {
  if (serverHandlesAuth()) return;
  if (!force && cachedExpiry - REFRESH_MARGIN_MS > Date.now()) return;
  if (!force && !cachedExpiry) {
    const stored = await kvGet<string>(KV_TOKEN_EXPIRES_AT);
    const parsed = stored ? Date.parse(stored) : NaN;
    if (Number.isFinite(parsed)) cachedExpiry = parsed;
    if (cachedExpiry - REFRESH_MARGIN_MS > Date.now()) return;
  }
  inflight ??= requestRefresh(force).finally(() => {
    inflight = undefined;
  });
  return inflight;
}

/**
 * fetch() for billing endpoints: ensures a token first, and on 401 forces one refresh and retries
 * (covers tokens revoked or rotated outside the app).
 */
export async function billingFetch(url: string, init?: RequestInit): Promise<Response> {
  await ensureBillingToken();
  const res = await fetch(url, init);
  if (res.status !== 401 || serverHandlesAuth()) return res;
  await ensureBillingToken(true);
  return fetch(url, init);
}

/** Test-only: reset module state. */
export function __resetAuthState() {
  cachedExpiry = 0;
  inflight = undefined;
}
