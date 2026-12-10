import { apiAudience, billingKvKeys, CLOUD_ENVS, type CloudEnv, isCloudEnv, loginTokenUrl } from '../shared/cloudEnv';

/**
 * Backend endpoint: refresh the Cribl.Cloud Billing API bearer token, server-side.
 *
 * Invoked by:
 *   - the schedule in config/schedules.yml (every 12 hours; tokens last 24), and
 *   - the UI on demand (`POST CRIBL_API_URL + '/endpoints/billing-token'`), e.g. after a 401.
 *
 * Environment (production cribl.cloud or staging cribl-staging.cloud): the UI names it in the
 * body (`{ env }`). Scheduled calls have no body, so they refresh the environment selected in the
 * saved settings (KV `chargeback/config`), defaulting to production.
 *
 * Flow — the token never reaches the browser, and the client secret never reaches this code:
 *   1. POST https://login.<domain>/oauth/token with only grant_type + audience. The platform proxy
 *      injects `Authorization: Basic <kv.billingClientBasic…>` (config/proxies.yml).
 *   2. Write the access token to that environment's encrypted KV token key; proxies.yml injects
 *      it into gateway.<domain> requests.
 *   3. Write the (non-secret) expiry next to it.
 *
 * Responds with `{ ok, env, refreshed, expiresAt }` — never the token.
 */

const CONFIG_KEY = 'chargeback/config';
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

async function readExpiry(fetchFn: Fetch, appId: string, key: string): Promise<number> {
  const res = await fetchFn(kvPath(appId, key));
  if (!res.ok) return 0;
  const text = (await res.text()).trim().replace(/^"|"$/g, '');
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : 0;
}

type RefreshBody = { force?: unknown; env?: unknown } | null;

async function parseBody(request: Request): Promise<{ force: boolean; env?: CloudEnv; badEnv?: boolean }> {
  let body: RefreshBody;
  try {
    body = (await request.json()) as RefreshBody;
  } catch {
    return { force: false }; // scheduled calls and empty bodies
  }
  const env = body?.env;
  if (env !== undefined && !isCloudEnv(env)) return { force: false, badEnv: true };
  return { force: body?.force === true, env: isCloudEnv(env) ? env : undefined };
}

/** Environment selected in the saved settings, for scheduled calls. */
async function configuredEnv(fetchFn: Fetch, appId: string): Promise<CloudEnv> {
  try {
    const res = await fetchFn(kvPath(appId, CONFIG_KEY));
    if (!res.ok) return 'production';
    const config = JSON.parse(await res.text()) as { cloudEnv?: unknown };
    return isCloudEnv(config?.cloudEnv) ? config.cloudEnv : 'production';
  } catch {
    return 'production';
  }
}

/** Core logic, with fetch injectable for tests. */
export async function refreshToken(request: Request, context: Context, fetchFn: Fetch = fetch): Promise<Response> {
  const parsed = await parseBody(request);
  if (parsed.badEnv) return json(400, { ok: false, error: 'Unknown Cribl.Cloud environment.' });
  const { force } = parsed;
  const env = parsed.env ?? (await configuredEnv(fetchFn, context.appId));
  const keys = billingKvKeys(env);
  const label = CLOUD_ENVS[env].label;

  if (!force) {
    const expiresAt = await readExpiry(fetchFn, context.appId, keys.tokenExpiresAt);
    if (expiresAt - MIN_REMAINING_MS > Date.now()) {
      return json(200, { ok: true, env, refreshed: false, expiresAt: new Date(expiresAt).toISOString() });
    }
  }

  const tokenRes = await fetchFn(loginTokenUrl(env), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ grant_type: 'client_credentials', audience: apiAudience(env) }),
  });
  if (!tokenRes.ok) {
    const rejected = tokenRes.status === 401 || tokenRes.status === 403;
    // Never log or return the response body — it may echo credential details.
    console.error(`billing-token: ${env} token request failed with HTTP ${tokenRes.status}`);
    return json(rejected ? 401 : 502, {
      ok: false,
      env,
      error: rejected
        ? `Cribl.Cloud ${label} rejected the billing API credential. An administrator needs to re-enter the ${label} credential in Settings.`
        : `The Cribl.Cloud ${label} token service returned HTTP ${tokenRes.status}. Try again later.`,
    });
  }

  const body = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
  if (!body.access_token) return json(502, { ok: false, env, error: 'Token response did not include an access token.' });
  const expiresAt = new Date(Date.now() + (body.expires_in ?? 3600) * 1000).toISOString();

  const put = (key: string, value: string, encrypted: boolean) =>
    fetchFn(kvPath(context.appId, key, encrypted), {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: value,
    });
  const tokenWrite = await put(keys.token, body.access_token, true);
  if (!tokenWrite.ok) {
    console.error(`billing-token: KV write failed with HTTP ${tokenWrite.status}`);
    return json(502, { ok: false, env, error: `Could not save the ${label} token to the app's KV store (HTTP ${tokenWrite.status}).` });
  }
  await put(keys.tokenExpiresAt, JSON.stringify(expiresAt), false);

  console.log(`billing-token: ${env} refreshed; expires ${expiresAt}`);
  return json(200, { ok: true, env, refreshed: true, expiresAt });
}

export async function onRequest(request: Request, context: Context): Promise<Response> {
  try {
    return await refreshToken(request, context);
  } catch (err) {
    console.error(`billing-token: unexpected error: ${err instanceof Error ? err.message : String(err)}`);
    return json(500, { ok: false, error: 'Token refresh failed unexpectedly.' });
  }
}
