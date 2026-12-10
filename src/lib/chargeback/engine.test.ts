import { describe, expect, it } from 'vitest';
import { allocate, sumBy } from './engine';
import { type ChargebackConfig, ORG_LEVEL, UNALLOCATED, type UsageRecord } from './types';

const base: ChargebackConfig = {
  version: 1,
  dataSource: 'demo',
  cloudEnv: 'production',
  organizationIds: { production: 'org', staging: '' },
  creditRate: 1,
  currency: 'USD',
  costCenters: [
    { id: 'eng', name: 'Engineering' },
    { id: 'sec', name: 'Security' },
    { id: 'it', name: 'Shared IT' },
  ],
  rules: [],
  unallocatedPolicy: { mode: 'hold' },
};

const usage: UsageRecord[] = [
  { period: '2026-01', workspace: 'main', product: 'Stream', credits: 1000 },
  { period: '2026-01', workspace: 'main', product: 'Search', credits: 200 },
  { period: '2026-01', workspace: 'security', product: 'Stream', credits: 600 },
  { period: '2026-01', workspace: 'sandbox', product: 'Stream', credits: 100 },
  { period: '2026-01', workspace: ORG_LEVEL, product: 'Insights', credits: 100 },
];

const totals = (cfg: ChargebackConfig) => Object.fromEntries(sumBy(allocate(usage, cfg).lines, (l) => l.costCenterId));

describe('allocate', () => {
  it('charges matched Workspaces and holds the rest as unallocated', () => {
    const cfg = { ...base, rules: [
      { id: 'r1', dimension: 'workspace' as const, match: 'main', splits: [{ costCenterId: 'eng', percent: 100 }] },
      { id: 'r2', dimension: 'workspace' as const, match: 'security', splits: [{ costCenterId: 'sec', percent: 100 }] },
    ] };
    const result = allocate(usage, cfg);
    expect(totals(cfg)).toEqual({ eng: 1200, sec: 600, [UNALLOCATED]: 200 });
    expect(result.totalCredits).toBe(2000);
    expect(result.unallocatedCredits).toBe(200);
    expect(result.allocatedCredits).toBe(1800);
  });

  it('splits a Workspace across cost centers by percentage and conserves credits', () => {
    const cfg = { ...base, rules: [
      { id: 'r1', dimension: 'workspace' as const, match: 'main', splits: [{ costCenterId: 'eng', percent: 70 }, { costCenterId: 'sec', percent: 30 }] },
    ] };
    const t = totals(cfg);
    expect(t.eng).toBeCloseTo(840);
    expect(t.sec).toBeCloseTo(360);
    const sum = Object.values(t).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(2000);
  });

  it('uses * as a catch-all after exact matches', () => {
    const cfg = { ...base, rules: [
      { id: 'all', dimension: 'workspace' as const, match: '*', splits: [{ costCenterId: 'it', percent: 100 }] },
      { id: 'r1', dimension: 'workspace' as const, match: 'main', splits: [{ costCenterId: 'eng', percent: 100 }] },
    ] };
    expect(totals(cfg)).toEqual({ eng: 1200, it: 800 });
  });

  it('skips rules whose splits do not total 100% and warns', () => {
    const cfg = { ...base, rules: [
      { id: 'bad', dimension: 'workspace' as const, match: 'main', splits: [{ costCenterId: 'eng', percent: 60 }] },
    ] };
    const result = allocate(usage, cfg);
    expect(result.unallocatedCredits).toBe(2000);
    expect(result.warnings.map((w) => w.ruleId)).toContain('bad');
  });

  it('skips rules referencing deleted cost centers', () => {
    const cfg = { ...base, rules: [
      { id: 'gone', dimension: 'workspace' as const, match: 'main', splits: [{ costCenterId: 'nope', percent: 100 }] },
    ] };
    expect(allocate(usage, cfg).unallocatedCredits).toBe(2000);
  });

  it('applies only the first of duplicate rules', () => {
    const cfg = { ...base, rules: [
      { id: 'a', dimension: 'workspace' as const, match: 'main', splits: [{ costCenterId: 'eng', percent: 100 }] },
      { id: 'b', dimension: 'workspace' as const, match: 'main', splits: [{ costCenterId: 'sec', percent: 100 }] },
    ] };
    const result = allocate(usage, cfg);
    expect(totals(cfg).eng).toBe(1200);
    expect(totals(cfg).sec).toBeUndefined();
    expect(result.warnings.some((w) => w.ruleId === 'b')).toBe(true);
  });

  it('charges unallocated usage to a designated cost center', () => {
    const cfg: ChargebackConfig = { ...base, unallocatedPolicy: { mode: 'costCenter', costCenterId: 'it' }, rules: [
      { id: 'r1', dimension: 'workspace', match: 'main', splits: [{ costCenterId: 'eng', percent: 100 }] },
    ] };
    expect(totals(cfg)).toEqual({ eng: 1200, it: 800 });
  });

  it('spreads unallocated usage proportionally to allocated usage', () => {
    const cfg: ChargebackConfig = { ...base, unallocatedPolicy: { mode: 'proportional' }, rules: [
      { id: 'r1', dimension: 'workspace', match: 'main', splits: [{ costCenterId: 'eng', percent: 100 }] },
      { id: 'r2', dimension: 'workspace', match: 'security', splits: [{ costCenterId: 'sec', percent: 100 }] },
    ] };
    // 200 unallocated split 1200:600 → eng +133.33, sec +66.67
    const t = totals(cfg);
    expect(t.eng).toBeCloseTo(1333.333, 2);
    expect(t.sec).toBeCloseTo(666.667, 2);
    expect(t[UNALLOCATED]).toBeUndefined();
  });

  it('keeps usage unallocated under proportional policy when nothing was allocated', () => {
    const cfg: ChargebackConfig = { ...base, unallocatedPolicy: { mode: 'proportional' } };
    expect(allocate(usage, cfg).unallocatedCredits).toBe(2000);
  });

  it('holds usage when the policy cost center was deleted', () => {
    const cfg: ChargebackConfig = { ...base, unallocatedPolicy: { mode: 'costCenter', costCenterId: 'deleted' } };
    const result = allocate(usage, cfg);
    expect(result.unallocatedCredits).toBe(2000);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('proportional weights are per period', () => {
    const records: UsageRecord[] = [
      { period: '2026-01', workspace: 'main', product: 'Stream', credits: 100 },
      { period: '2026-02', workspace: 'security', product: 'Stream', credits: 100 },
      { period: '2026-01', workspace: 'x', product: 'Stream', credits: 10 },
      { period: '2026-02', workspace: 'x', product: 'Stream', credits: 10 },
    ];
    const cfg: ChargebackConfig = { ...base, unallocatedPolicy: { mode: 'proportional' }, rules: [
      { id: 'r1', dimension: 'workspace', match: 'main', splits: [{ costCenterId: 'eng', percent: 100 }] },
      { id: 'r2', dimension: 'workspace', match: 'security', splits: [{ costCenterId: 'sec', percent: 100 }] },
    ] };
    const byKey = Object.fromEntries(sumBy(allocate(records, cfg).lines, (l) => `${l.period}:${l.costCenterId}`));
    expect(byKey).toEqual({ '2026-01:eng': 110, '2026-02:sec': 110 });
  });
});
