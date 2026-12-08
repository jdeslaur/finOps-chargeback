import { getCriblApiUrl, parseCloudHost } from '../env';
import { kvGet, kvSet } from '../kv';
import type { ChargebackConfig } from './types';

export const CONFIG_KEY = 'chargeback/config';

export function defaultConfig(): ChargebackConfig {
  const detected = parseCloudHost(getCriblApiUrl());
  return {
    version: 1,
    dataSource: detected ? 'billingApi' : 'demo',
    organizationId: detected?.organizationId ?? '',
    creditRate: 1,
    currency: 'USD',
    costCenters: [],
    rules: [],
    unallocatedPolicy: { mode: 'hold' },
  };
}

/** Merge a stored config over defaults so new fields get sensible values after upgrades. */
export function normalizeConfig(stored: Partial<ChargebackConfig> | undefined): ChargebackConfig {
  const base = defaultConfig();
  if (!stored || typeof stored !== 'object') return base;
  return {
    ...base,
    ...stored,
    version: 1,
    costCenters: Array.isArray(stored.costCenters) ? stored.costCenters : [],
    rules: Array.isArray(stored.rules) ? stored.rules : [],
    unallocatedPolicy: stored.unallocatedPolicy ?? base.unallocatedPolicy,
    creditRate: Number.isFinite(stored.creditRate) && (stored.creditRate as number) >= 0 ? (stored.creditRate as number) : 1,
  };
}

export async function loadConfig(): Promise<ChargebackConfig> {
  return normalizeConfig(await kvGet<Partial<ChargebackConfig>>(CONFIG_KEY));
}

export async function saveConfig(config: ChargebackConfig): Promise<void> {
  await kvSet(CONFIG_KEY, config);
}

export function newId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}
