/**
 * Backend endpoint: refresh the Cribl.Cloud Billing API bearer token, server-side.
 *
 * Invoked by:
 *   - the schedule in config/schedules.yml (every 12 hours; tokens last 24), and
 *   - the UI on demand (`POST CRIBL_API_URL + '/endpoints/billing-token'`), e.g. after a 401.
 *
 * Flow — the token never reaches the browser, and the client secret never reaches this code:
 *   1. POST https://login.cribl.cloud/oauth/token with only grant_type + audience. The platform
 *      proxy injects `Authorization: Basic <kv.billingClientBasic>` (config/proxies.yml).
 *   2. Write the access token to KV `billingToken` with encrypted=true; proxies.yml injects it
 *      into gateway.cribl.cloud requests.
 *   3. Write the (non-secret) expiry to KV `billingTokenExpiresAt`.
 *
 * Responds with `{ ok, refreshed, expiresAt }` — never the token.
 */

export const KV_TOKEN = 'billingToken';
export const KV_TOKEN_EXPIRES_AT = 'billingTokenExpiresAt';
const TOKEN_URL = 'https://login.cribl.cloud/oauth/token';
const AUDIENCE = 'https://api.cribl.cloud';
/** Skip refresh when the current token is valid for at least this long. */
const MIN_REMAINING_MS = 60 * 60 * 1000;

type Fetch = typeof fetch;

interface Context {
  appId: string;
}

function kvPath(appId: string, key: string, encrypted = false): string {
  return `/api/v1/a/${encodeURIComponent(appId)}/kvstore/${encodeURIComponent(key)}${encrypted ? '?encrypted=true' : ''}`;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function readExpiry(fetchFn: Fetch, appId: string): Promise<number> {
  const res = await fetchFn(kvPath(appId, KV_TOKEN_EXPIRES_AT));
  if (!res.ok) return 0;
  const text = (await res.text()).trim().replace(/^"|"$/g, '');
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function parseForce(request: Request): Promise<boolean> {
  try {
    const body = (await request.json()) as { force?: unknown } | null;
    return body?.force === true;
  } catch {
    return false; // scheduled calls and empty bodies
  }
}

/** Core logic, with fetch injectable for tests. */
export async function refreshToken(request: Request, context: Context, fetchFn: Fetch = fetch): Promise<Response> {
  const force = await parseForce(request);

  if (!force) {
    const expiresAt = await readExpiry(fetchFn, context.appId);
    if (expiresAt - MIN_REMAINING_MS > Date.now()) {
      return json(200, { ok: true, refreshed: false, expiresAt: new Date(expiresAt).toISOString() });
    }
  }

  const tokenRes = await fetchFn(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ grant_type: 'client_credentials', audience: AUDIENCE }),
  });
  if (!tokenRes.ok) {
    const rejected = tokenRes.status === 401 || tokenRes.status === 403;
    // Never log or return the response body — it may echo credential details.
    console.error(`billing-token: token request failed with HTTP ${tokenRes.status}`);
    return json(rejected ? 401 : 502, {
      ok: false,
      error: rejected
        ? 'Cribl.Cloud rejected the billing API credential. An administrator needs to re-enter it in Settings.'
        : `The Cribl.Cloud token service returned HTTP ${tokenRes.status}. Try again later.`,
    });
  }

  const body = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
  if (!body.access_token) return json(502, { ok: false, error: 'Token response did not include an access token.' });
  const expiresAt = new Date(Date.now() + (body.expires_in ?? 3600) * 1000).toISOString();

  const put = (key: string, value: string, encrypted: boolean) =>
    fetchFn(kvPath(context.appId, key, encrypted), {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: value,
    });
  const tokenWrite = await put(KV_TOKEN, body.access_token, true);
  if (!tokenWrite.ok) {
    console.error(`billing-token: KV write failed with HTTP ${tokenWrite.status}`);
    return json(502, { ok: false, error: `Could not save the token to the app's KV store (HTTP ${tokenWrite.status}).` });
  }
  await put(KV_TOKEN_EXPIRES_AT, JSON.stringify(expiresAt), false);

  console.log(`billing-token: refreshed; expires ${expiresAt}`);
  return json(200, { ok: true, refreshed: true, expiresAt });
}

export async function onRequest(request: Request, context: Context): Promise<Response> {
  try {
    return await refreshToken(request, context);
  } catch (err) {
    console.error(`billing-token: unexpected error: ${err instanceof Error ? err.message : String(err)}`);
    return json(500, { ok: false, error: 'Token refresh failed unexpectedly.' });
  }
}
