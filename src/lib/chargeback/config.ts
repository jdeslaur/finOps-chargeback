import { getCriblApiUrl, parseCloudHost } from '../env';
import { kvGet, kvSet } from '../kv';
import { type CloudEnv, isCloudEnv } from '../../../shared/cloudEnv';
import { STAGING_AVAILABLE } from '../buildFlavor';
import type { ChargebackConfig } from './types';

export const CONFIG_KEY = 'chargeback/config';

export function defaultConfig(): ChargebackConfig {
  const detected = parseCloudHost(getCriblApiUrl());
  // Production by default, even inside a staging Workspace: staging is opt-in, in Settings.
  const cloudEnv: CloudEnv = 'production';
  return {
    version: 1,
    dataSource: detected ? 'billingApi' : 'demo',
    cloudEnv,
    organizationIds: { production: '', staging: '', ...(detected ? { [detected.cloudEnv]: detected.organizationId } : {}) },
    creditRate: 1,
    currency: 'USD',
    costCenters: [],
    rules: [],
    unallocatedPolicy: { mode: 'hold' },
  };
}

/** Settings saved before staging support had a single `organizationId`. */
type StoredConfig = Partial<ChargebackConfig> & { organizationId?: string };

/** Merge a stored config over defaults so new fields get sensible values after upgrades. */
export function normalizeConfig(stored: StoredConfig | undefined): ChargebackConfig {
  const base = defaultConfig();
  if (!stored || typeof stored !== 'object') return base;
  const { organizationId: legacyOrgId, ...rest } = stored;
  // Older configs predate the environment setting; they were always production.
  // Customer builds only know production, whatever an earlier (staging-capable) build saved.
  const cloudEnv: CloudEnv = STAGING_AVAILABLE && isCloudEnv(stored.cloudEnv) ? stored.cloudEnv : 'production';
  const organizationIds: Record<CloudEnv, string> = {
    ...base.organizationIds,
    ...(typeof legacyOrgId === 'string' && legacyOrgId ? { production: legacyOrgId } : {}),
    ...(stored.organizationIds && typeof stored.organizationIds === 'object' ? stored.organizationIds : {}),
  };
  return {
    ...base,
    ...rest,
    version: 1,
    cloudEnv,
    organizationIds,
    costCenters: Array.isArray(stored.costCenters) ? stored.costCenters : [],
    rules: Array.isArray(stored.rules) ? stored.rules : [],
    unallocatedPolicy: stored.unallocatedPolicy ?? base.unallocatedPolicy,
    creditRate: Number.isFinite(stored.creditRate) && (stored.creditRate as number) >= 0 ? (stored.creditRate as number) : 1,
  };
}

export async function loadConfig(): Promise<ChargebackConfig> {
  return normalizeConfig(await kvGet<StoredConfig>(CONFIG_KEY));
}

/** Organization ID for the selected environment. */
export function activeOrganizationId(config: Pick<ChargebackConfig, 'cloudEnv' | 'organizationIds'>): string {
  return config.organizationIds[config.cloudEnv] ?? '';
}

export async function saveConfig(config: ChargebackConfig): Promise<void> {
  await kvSet(CONFIG_KEY, config);
}

export function newId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}
