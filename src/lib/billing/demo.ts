import type { UsageRecord } from '../chargeback/types';
import { ORG_LEVEL } from '../chargeback/types';

/**
 * Deterministic demo data: per-Workspace, per-product monthly credits.
 * Used when the data source is "demo" (local dev, or before the billing API is wired up).
 */

export const DEMO_WORKSPACES = ['main', 'security', 'observability', 'sandbox'];

const PROFILE: Record<string, Record<string, number>> = {
  main: { Stream: 14200, Search: 3100, Lake: 1800, Infrastructure: 2400 },
  security: { Stream: 8600, Search: 5200, Lake: 2600, Guard: 900 },
  observability: { Stream: 5100, Search: 1900, Lake: 700, Edge: 1300 },
  sandbox: { Stream: 420, Search: 160 },
  [ORG_LEVEL]: { Insights: 1500 },
};

/** Small deterministic wobble so months differ but reloads don't. */
function wobble(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return 0.85 + ((h >>> 0) % 3000) / 10000;
}

export function demoUsage(periods: string[]): UsageRecord[] {
  const records: UsageRecord[] = [];
  for (const period of periods) {
    for (const [workspace, products] of Object.entries(PROFILE)) {
      for (const [product, base] of Object.entries(products)) {
        records.push({ period, workspace, product, credits: base * wobble(`${period}|${workspace}|${product}`) });
      }
    }
  }
  return records;
}
