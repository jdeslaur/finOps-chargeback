/**
 * Cribl.Cloud environments the app can talk to. Shared by the frontend (src/) and the backend
 * endpoint (backend/) so hostnames and KV key names can never drift apart.
 *
 * Every host here must also be declared in config/proxies.yml.
 */

export type CloudEnv = 'production' | 'staging';

export const CLOUD_ENVS: Record<CloudEnv, { label: string; domain: string }> = {
  production: { label: 'Production', domain: 'cribl.cloud' },
  staging: { label: 'Staging', domain: 'cribl-staging.cloud' },
};

export function isCloudEnv(value: unknown): value is CloudEnv {
  return value === 'production' || value === 'staging';
}

/** OAuth token endpoint for API Credentials. */
export function loginTokenUrl(env: CloudEnv): string {
  return `https://login.${CLOUD_ENVS[env].domain}/oauth/token`;
}

/** OAuth audience. Not the URL for API calls; it only identifies the API being granted. */
export function apiAudience(env: CloudEnv): string {
  return `https://api.${CLOUD_ENVS[env].domain}`;
}

/** Management-plane API (billing, workspaces). */
export function gatewayOrigin(env: CloudEnv): string {
  return `https://gateway.${CLOUD_ENVS[env].domain}`;
}

/**
 * KV keys per environment. Production keeps the original names so credentials saved before
 * staging support existed keep working; staging gets a `Staging` suffix. Flat names (no slashes)
 * so config/proxies.yml can reference them as `kv.<name>`.
 */
export function billingKvKeys(env: CloudEnv) {
  const suffix = env === 'production' ? '' : 'Staging';
  return {
    /** ENCRYPTED base64("clientId:clientSecret"); injected on login.<domain>. */
    clientBasic: `billingClientBasic${suffix}`,
    /** ENCRYPTED bearer token; injected on gateway.<domain>. */
    token: `billingToken${suffix}`,
    /** Plain ISO timestamp. */
    tokenExpiresAt: `billingTokenExpiresAt${suffix}`,
    /** Plain ISO timestamp, shown in Settings. */
    clientUpdatedAt: `billingClientUpdatedAt${suffix}`,
  };
}

/** Environment a Cribl.Cloud hostname belongs to, or undefined for other hosts. */
export function cloudEnvForHost(hostname: string): CloudEnv | undefined {
  const host = hostname.toLowerCase();
  if (host === CLOUD_ENVS.staging.domain || host.endsWith(`.${CLOUD_ENVS.staging.domain}`)) return 'staging';
  if (host === CLOUD_ENVS.production.domain || host.endsWith(`.${CLOUD_ENVS.production.domain}`)) return 'production';
  return undefined;
}
