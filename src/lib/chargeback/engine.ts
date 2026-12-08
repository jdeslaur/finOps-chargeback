import {
  type AllocationLine,
  type AllocationResult,
  type AllocationRule,
  type AllocationWarning,
  type ChargebackConfig,
  type Dimension,
  type UsageRecord,
  UNALLOCATED,
} from './types';

const EPSILON = 1e-6;

/** Value of a record for a given dimension. Extend alongside `Dimension`. */
function dimensionValue(record: UsageRecord, dimension: Dimension): string {
  switch (dimension) {
    case 'workspace':
      return record.workspace;
  }
}

export function splitTotal(rule: AllocationRule): number {
  return rule.splits.reduce((sum, s) => sum + (Number.isFinite(s.percent) ? s.percent : 0), 0);
}

/** Validate rules against config; returns warnings plus the set of usable rules. */
export function validateRules(config: ChargebackConfig): { usable: AllocationRule[]; warnings: AllocationWarning[] } {
  const warnings: AllocationWarning[] = [];
  const usable: AllocationRule[] = [];
  const knownCostCenters = new Set(config.costCenters.map((c) => c.id));
  const seen = new Set<string>();

  for (const rule of config.rules) {
    const key = `${rule.dimension}:${rule.match}`;
    if (!rule.match.trim()) {
      warnings.push({ ruleId: rule.id, message: 'Rule has no match value and was skipped.' });
      continue;
    }
    if (seen.has(key)) {
      warnings.push({ ruleId: rule.id, message: `Duplicate rule for ${rule.match}; only the first is applied.` });
      continue;
    }
    if (rule.splits.length === 0) {
      warnings.push({ ruleId: rule.id, message: `Rule for ${rule.match} has no cost centers; usage stays unallocated.` });
      continue;
    }
    const unknown = rule.splits.filter((s) => !knownCostCenters.has(s.costCenterId));
    if (unknown.length > 0) {
      warnings.push({ ruleId: rule.id, message: `Rule for ${rule.match} references a deleted cost center; usage stays unallocated.` });
      continue;
    }
    if (rule.splits.some((s) => !Number.isFinite(s.percent) || s.percent < 0)) {
      warnings.push({ ruleId: rule.id, message: `Rule for ${rule.match} has an invalid percentage; usage stays unallocated.` });
      continue;
    }
    const total = splitTotal(rule);
    if (Math.abs(total - 100) > EPSILON) {
      warnings.push({ ruleId: rule.id, message: `Splits for ${rule.match} add up to ${total}%, not 100%; usage stays unallocated.` });
      continue;
    }
    seen.add(key);
    usable.push(rule);
  }
  return { usable, warnings };
}

function findRule(record: UsageRecord, rules: AllocationRule[]): AllocationRule | undefined {
  let wildcard: AllocationRule | undefined;
  for (const rule of rules) {
    if (rule.match === '*') {
      wildcard ??= rule;
      continue;
    }
    if (dimensionValue(record, rule.dimension) === rule.match) return rule;
  }
  return wildcard;
}

/**
 * Allocate usage to cost centers.
 *
 * 1. Each record is matched to a rule (exact match first, then `*`).
 * 2. Matched credits are split by percentage.
 * 3. Unmatched credits are handled by the unallocated policy:
 *    - hold: reported as UNALLOCATED
 *    - costCenter: charged to a designated cost center (e.g. "Shared IT")
 *    - proportional: spread over cost centers by their share of allocated credits
 *      in the same period (falls back to UNALLOCATED if nothing was allocated)
 */
export function allocate(records: UsageRecord[], config: ChargebackConfig): AllocationResult {
  const { usable, warnings } = validateRules(config);
  const lines: AllocationLine[] = [];
  const unmatched: UsageRecord[] = [];

  for (const record of records) {
    if (!Number.isFinite(record.credits) || record.credits === 0) continue;
    const rule = findRule(record, usable);
    if (!rule) {
      unmatched.push(record);
      continue;
    }
    for (const split of rule.splits) {
      if (split.percent === 0) continue;
      lines.push({
        period: record.period,
        costCenterId: split.costCenterId,
        workspace: record.workspace,
        product: record.product,
        credits: (record.credits * split.percent) / 100,
        source: rule.id,
      });
    }
  }

  const policy = config.unallocatedPolicy;
  const policyTargetValid =
    policy.mode !== 'costCenter' || config.costCenters.some((c) => c.id === policy.costCenterId);
  if (!policyTargetValid) {
    warnings.push({ message: 'Unallocated usage is set to go to a cost center that no longer exists; holding it as unallocated.' });
  }

  // Per-period weights for proportional spreading, computed from directly allocated lines only.
  const weights = new Map<string, Map<string, number>>();
  if (policy.mode === 'proportional') {
    for (const line of lines) {
      const byCc = weights.get(line.period) ?? new Map<string, number>();
      byCc.set(line.costCenterId, (byCc.get(line.costCenterId) ?? 0) + line.credits);
      weights.set(line.period, byCc);
    }
  }

  for (const record of unmatched) {
    if (policy.mode === 'costCenter' && policyTargetValid) {
      lines.push({ ...record, costCenterId: policy.costCenterId, source: 'policy:costCenter' });
      continue;
    }
    if (policy.mode === 'proportional') {
      const byCc = weights.get(record.period);
      const total = byCc ? [...byCc.values()].reduce((a, b) => a + b, 0) : 0;
      if (byCc && total > 0) {
        for (const [costCenterId, weight] of byCc) {
          lines.push({ ...record, costCenterId, credits: (record.credits * weight) / total, source: 'policy:proportional' });
        }
        continue;
      }
    }
    lines.push({ ...record, costCenterId: UNALLOCATED, source: 'unmatched' });
  }

  const totalCredits = records.reduce((sum, r) => sum + (Number.isFinite(r.credits) ? r.credits : 0), 0);
  const unallocatedCredits = lines.filter((l) => l.costCenterId === UNALLOCATED).reduce((s, l) => s + l.credits, 0);
  return {
    lines,
    totalCredits,
    allocatedCredits: totalCredits - unallocatedCredits,
    unallocatedCredits,
    warnings,
  };
}

/** Sum lines by a key. Handy for building report tables. */
export function sumBy<K extends string>(lines: AllocationLine[], key: (l: AllocationLine) => K): Map<K, number> {
  const out = new Map<K, number>();
  for (const line of lines) out.set(key(line), (out.get(key(line)) ?? 0) + line.credits);
  return out;
}
