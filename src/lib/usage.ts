import { fetchCreditsTimeseries, toWorkspaceUsageRecords } from './billing/client';
import { demoUsage } from './billing/demo';
import { activeOrganizationId } from './chargeback/config';
import type { ChargebackConfig, UsageRecord } from './chargeback/types';

/** `YYYY-MM` for the month containing `date` (UTC). */
export function monthKey(date: Date): string {
  return date.toISOString().slice(0, 7);
}

/** The last `count` months, newest first, as `YYYY-MM` (UTC). Includes the current month. */
export function recentMonths(count: number, now = new Date()): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(monthKey(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1))));
  }
  return out;
}

export function monthRange(period: string): { start: Date; end: Date } {
  const [y, m] = period.split('-').map(Number);
  return { start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 1)) };
}

export function formatMonth(period: string): string {
  const { start } = monthRange(period);
  return start.toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/**
 * Load monthly usage for a single billing period from the configured source. Live data is
 * grouped by Workspace (the chargeback dimension); the API can't also split it by product.
 */
export async function loadMonthlyUsage(
  config: Pick<ChargebackConfig, 'dataSource' | 'cloudEnv' | 'organizationIds'>,
  period: string,
  signal?: AbortSignal,
): Promise<UsageRecord[]> {
  if (config.dataSource === 'demo') return demoUsage([period]);
  const { start, end } = monthRange(period);
  const response = await fetchCreditsTimeseries({
    cloudEnv: config.cloudEnv,
    organizationId: activeOrganizationId(config),
    window: 'monthly',
    startingOn: start,
    endingBefore: end,
    groupBy: 'workspace',
    signal,
  });
  return toWorkspaceUsageRecords(response, 'monthly').filter((r) => r.period === period);
}
