import { useEffect, useState } from 'react';
import type { ChargebackConfig, UsageRecord } from '../lib/chargeback/types';
import { loadMonthlyUsage } from '../lib/usage';

export interface UsageState {
  records?: UsageRecord[];
  loading: boolean;
  error?: string;
}

/** Load usage for one or more months; re-fetches only when the source, org, or months change. */
export function useMonthlyUsage(config: Pick<ChargebackConfig, 'dataSource' | 'organizationId'>, periods: string[]): UsageState {
  const { dataSource, organizationId } = config;
  const requestKey = JSON.stringify([dataSource, organizationId, periods]);
  const [result, setResult] = useState<{ requestKey: string; records?: UsageRecord[]; error?: string }>();

  useEffect(() => {
    const controller = new AbortController();
    const [source, org, months] = JSON.parse(requestKey) as [ChargebackConfig['dataSource'], string, string[]];
    Promise.all(months.map((p) => loadMonthlyUsage({ dataSource: source, organizationId: org }, p, controller.signal)))
      .then((parts) => setResult({ requestKey, records: parts.flat() }))
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setResult({ requestKey, error: e instanceof Error ? e.message : String(e) });
      });
    return () => controller.abort();
  }, [requestKey]);

  // Loading is derived: the latest result belongs to a different request until it arrives.
  if (result?.requestKey !== requestKey) return { loading: true };
  return { loading: false, records: result.records, error: result.error };
}
