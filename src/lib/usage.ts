import { fetchCreditsTimeseries, toUsageRecords } from './billing/client';
import { demoUsage } from './billing/demo';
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

/** Load monthly usage for a single billing period from the configured source. */
export async function loadMonthlyUsage(
  config: Pick<ChargebackConfig, 'dataSource' | 'organizationId'>,
  period: string,
  signal?: AbortSignal,
): Promise<UsageRecord[]> {
  if (config.dataSource === 'demo') return demoUsage([period]);
  const { start, end } = monthRange(period);
  const response = await fetchCreditsTimeseries({
    organizationId: config.organizationId,
    window: 'monthly',
    startingOn: start,
    endingBefore: end,
    signal,
  });
  return toUsageRecords(response, 'monthly').filter((r) => r.period === period);
}
