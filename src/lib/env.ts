/**
 * Runtime environment helpers.
 *
 * Inside Cribl, the platform sets `window.CRIBL_API_URL` and `window.CRIBL_BASE_PATH`
 * (read-only — never assign them). During `npm run dev` they may be absent, so every
 * caller must tolerate `undefined`.
 */

import { CLOUD_ENVS, type CloudEnv, cloudEnvForHost, gatewayOrigin } from '../../shared/cloudEnv';

export interface CriblUser {
  id: string;
  username: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  initials?: string;
}

declare global {
  interface Window {
    CRIBL_API_URL?: string;
    CRIBL_BASE_PATH?: string;
    /** Provided by the platform (installed and Live Preview). Memoized; read-only. */
    getCriblUser?: () => Promise<CriblUser>;
  }
}

/** Signed-in Cribl member, or undefined when running outside Cribl. */
export async function getCriblUser(): Promise<CriblUser | undefined> {
  try {
    return await window.getCriblUser?.();
  } catch {
    return undefined;
  }
}

export function getCriblApiUrl(): string | undefined {
  return window.CRIBL_API_URL || undefined;
}

export function getCriblBasePath(): string {
  return window.CRIBL_BASE_PATH || '/';
}

/** True when running inside the Cribl app frame (platform globals present). */
export function isInCribl(): boolean {
  return Boolean(getCriblApiUrl());
}

/**
 * Cribl.Cloud Leader hosts look like `{workspace}-{organizationId}.<domain>`, where the domain
 * is `cribl.cloud` (production) or `cribl-staging.cloud` (staging). Workspace names are
 * alphanumeric, while Organization IDs may contain hyphens (e.g. `main-happy-otter-x1y2z3`), so
 * split on the first hyphen only. This is a best-effort default; Settings lets an admin override it.
 */
export function parseCloudHost(
  apiUrl: string | undefined,
): { workspace: string; organizationId: string; cloudEnv: CloudEnv } | undefined {
  if (!apiUrl) return undefined;
  let host: string;
  try {
    host = new URL(apiUrl).hostname;
  } catch {
    return undefined;
  }
  const cloudEnv = cloudEnvForHost(host);
  if (!cloudEnv) return undefined;
  const label = host.slice(0, -(CLOUD_ENVS[cloudEnv].domain.length + 1));
  const match = /^([a-z0-9]+)-([a-z0-9-]+)$/i.exec(label);
  if (!match) return undefined;
  return { workspace: match[1], organizationId: match[2], cloudEnv };
}

/**
 * Management-plane API base for an environment. Inside Cribl (installed or Live Preview) the
 * platform proxies the real host. In plain `npm run dev` outside Cribl, the Vite server proxies
 * `/gateway/<env>` and adds a token (see vite.config.ts).
 */
export function getGatewayBaseUrl(cloudEnv: CloudEnv): string {
  return import.meta.env.DEV && !isInCribl() ? `/gateway/${cloudEnv}` : gatewayOrigin(cloudEnv);
}
