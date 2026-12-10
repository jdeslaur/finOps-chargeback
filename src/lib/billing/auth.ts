import { billingKvKeys, CLOUD_ENVS, type CloudEnv } from '../../../shared/cloudEnv';
import { getCriblApiUrl } from '../env';
import { kvGet, kvSet } from '../kv';

/**
 * Billing API auth, driven by the app's KV store and a backend endpoint, kept separate per
 * Cribl.Cloud environment (see shared/cloudEnv.ts for key names):
 *
 * - clientBasic     ENCRYPTED. base64("clientId:clientSecret"). Written by Settings (or seeded by
 *                   an admin in App Settings > Key-Value Stores). Write-only from the browser;
 *                   proxies.yml injects it on login.<domain> requests.
 * - token           ENCRYPTED. Bearer token, written only by the `billing-token` backend endpoint
 *                   (backend/billingToken.ts) — never by or to the browser. proxies.yml injects it
 *                   on gateway.<domain> requests.
 * - tokenExpiresAt  Plain ISO timestamp, written by the backend.
 * - clientUpdatedAt Plain ISO timestamp shown in Settings.
 *
 * The backend refreshes the selected environment's token every 12 hours. The UI asks it for a
 * refresh only when the token looks expired, after a credential change, or after a 401.
 */

/** Ask for a refresh this long before expiry so in-flight requests don't race the deadline. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export class BillingAuthError extends Error {}

/** In plain `npm run dev` the Vite server authenticates /gateway/<env> itself (see vite.config.ts). */
function serverHandlesAuth(): boolean {
  return import.meta.env.DEV && !getCriblApiUrl();
}

/** Save an environment's API Credential. Only the encoded pair is stored, encrypted. */
export async function saveBillingCredential(cloudEnv: CloudEnv, clientId: string, clientSecret: string): Promise<void> {
  const id = clientId.trim();
  const secret = clientSecret.trim();
  if (!id || !secret) throw new BillingAuthError('Client ID and Client Secret are both required.');
  const keys = billingKvKeys(cloudEnv);
  await kvSet(keys.clientBasic, btoa(`${id}:${secret}`), { encrypted: true });
  await kvSet(keys.clientUpdatedAt, new Date().toISOString());
  cachedExpiry.delete(cloudEnv);
}

export async function getCredentialUpdatedAt(cloudEnv: CloudEnv): Promise<string | undefined> {
  return kvGet<string>(billingKvKeys(cloudEnv).clientUpdatedAt);
}

const cachedExpiry = new Map<CloudEnv, number>();
const inflight = new Map<CloudEnv, Promise<void>>();

async function requestRefresh(cloudEnv: CloudEnv, force: boolean): Promise<void> {
  const base = getCriblApiUrl();
  if (!base) throw new BillingAuthError('Open this app from Cribl to connect to the Billing API.');
  // Rewritten by the platform to /api/v1/a/<appId>/endpoints/billing-token.
  const res = await fetch(`${base}/endpoints/billing-token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ force, env: cloudEnv }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; expiresAt?: string; error?: string };
  if (!res.ok || !body.ok) {
    throw new BillingAuthError(body.error ?? `${CLOUD_ENVS[cloudEnv].label} token refresh failed (HTTP ${res.status}).`);
  }
  const parsed = body.expiresAt ? Date.parse(body.expiresAt) : NaN;
  cachedExpiry.set(cloudEnv, Number.isFinite(parsed) ? parsed : 0);
}

/**
 * Make sure KV holds a usable bearer token for an environment. Concurrent callers share one
 * refresh per environment.
 * @param force refresh even if the stored token looks valid (e.g. after a 401 or a new credential)
 */
export async function ensureBillingToken(cloudEnv: CloudEnv, force = false): Promise<void> {
  if (serverHandlesAuth()) return;
  const fresh = () => (cachedExpiry.get(cloudEnv) ?? 0) - REFRESH_MARGIN_MS > Date.now();
  if (!force && fresh()) return;
  if (!force && !cachedExpiry.has(cloudEnv)) {
    const stored = await kvGet<string>(billingKvKeys(cloudEnv).tokenExpiresAt);
    const parsed = stored ? Date.parse(stored) : NaN;
    if (Number.isFinite(parsed)) cachedExpiry.set(cloudEnv, parsed);
    if (fresh()) return;
  }
  let pending = inflight.get(cloudEnv);
  if (!pending) {
    pending = requestRefresh(cloudEnv, force).finally(() => inflight.delete(cloudEnv));
    inflight.set(cloudEnv, pending);
  }
  return pending;
}

/**
 * fetch() for billing endpoints: ensures a token first, and on 401 forces one refresh and retries
 * (covers tokens revoked or rotated outside the app).
 */
export async function billingFetch(cloudEnv: CloudEnv, url: string, init?: RequestInit): Promise<Response> {
  await ensureBillingToken(cloudEnv);
  const res = await fetch(url, init);
  if (res.status !== 401 || serverHandlesAuth()) return res;
  await ensureBillingToken(cloudEnv, true);
  return fetch(url, init);
}

/** Test-only: reset module state. */
export function __resetAuthState() {
  cachedExpiry.clear();
  inflight.clear();
}
