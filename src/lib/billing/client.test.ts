import { describe, expect, it, vi } from 'vitest';
import { ORG_LEVEL } from '../chargeback/types';
import { ALL_PRODUCTS, fetchContractWorkspaceIds, fetchCreditsTimeseries, toUsageRecords, toWorkspaceUsageRecords } from './client';
import { parseCloudHost } from '../env';
import { toStatementCsv } from '../chargeback/csv';

describe('toUsageRecords', () => {
  it('flattens the documented monthly response (product dimensions, no Workspace)', () => {
    const records = toUsageRecords({
      count: 1,
      items: [{
        date: '2026-01-01T00:00:00.000Z',
        credits: 45630.4751129743,
        dimensions: [
          { dimension: 'Stream', credits: 28417.38471928641 },
          { dimension: 'Search', credits: 17213.09039368789 },
        ],
      }],
    }, 'monthly');
    expect(records).toEqual([
      { period: '2026-01', workspace: ORG_LEVEL, product: 'Stream', credits: 28417.38471928641 },
      { period: '2026-01', workspace: ORG_LEVEL, product: 'Search', credits: 17213.09039368789 },
    ]);
  });

  it('returns no records for the real zero-usage response (no contract / free tier)', () => {
    // Captured from a live Billing Reader call, 2026-12-08.
    const records = toUsageRecords({ items: [{ date: '2026-11-01T00:00:00.000Z', credits: 0, dimensions: [] }], count: 1 }, 'monthly');
    expect(records).toEqual([]);
  });

  it('keeps period totals when there are no dimensions', () => {
    const records = toUsageRecords({ count: 1, items: [{ date: '2026-02-01T00:00:00.000Z', credits: 5 }] }, 'monthly');
    expect(records).toEqual([{ period: '2026-02', workspace: ORG_LEVEL, product: 'Total', credits: 5 }]);
  });
});

describe('toWorkspaceUsageRecords (groupBy=workspace)', () => {
  it('maps each Workspace dimension and puts unattributed credits at Organization level', () => {
    const records = toWorkspaceUsageRecords({
      count: 1,
      items: [{
        date: '2026-01-01T00:00:00.000Z',
        credits: 100,
        dimensions: [
          { dimension: 'main', credits: 60 },
          { dimension: 'security', credits: 30 },
        ],
      }],
    }, 'monthly');
    expect(records).toEqual([
      { period: '2026-01', workspace: 'main', product: ALL_PRODUCTS, credits: 60 },
      { period: '2026-01', workspace: 'security', product: ALL_PRODUCTS, credits: 30 },
      { period: '2026-01', workspace: ORG_LEVEL, product: ALL_PRODUCTS, credits: 10 },
    ]);
    expect(records.reduce((t, r) => t + r.credits, 0)).toBe(100);
  });

  it('adds no Organization-level record when Workspaces account for everything (within rounding)', () => {
    const records = toWorkspaceUsageRecords({
      count: 1,
      items: [{ date: '2026-02-01T00:00:00.000Z', credits: 0.3, dimensions: [{ dimension: 'a', credits: 0.1 }, { dimension: 'b', credits: 0.2 }] }],
    }, 'monthly');
    expect(records.map((r) => r.workspace)).toEqual(['a', 'b']);
  });

  it('reports a month with no Workspace breakdown (e.g. plan-era) entirely at Organization level', () => {
    const records = toWorkspaceUsageRecords({ count: 1, items: [{ date: '2025-03-01T00:00:00.000Z', credits: 42, dimensions: [] }] }, 'monthly');
    expect(records).toEqual([{ period: '2025-03', workspace: ORG_LEVEL, product: ALL_PRODUCTS, credits: 42 }]);
  });

  it('returns nothing for a zero-usage month', () => {
    expect(toWorkspaceUsageRecords({ count: 1, items: [{ date: '2026-11-01T00:00:00.000Z', credits: 0, dimensions: [] }] }, 'monthly')).toEqual([]);
  });
});

describe('fetchCreditsTimeseries', () => {
  it('sends groupBy=workspace when asked', async () => {
    vi.stubGlobal('window', {});
    vi.stubEnv('DEV', true);
    const fetchMock = vi.fn(async () => new Response('{"items":[],"count":0}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await fetchCreditsTimeseries({
      cloudEnv: 'production', organizationId: 'org', window: 'monthly',
      startingOn: new Date('2026-01-01T00:00:00Z'), endingBefore: new Date('2026-02-01T00:00:00Z'), groupBy: 'workspace',
    });
    const url = new URL(String((fetchMock.mock.calls[0] as unknown[])[0]), 'http://x');
    expect(url.pathname).toBe('/gateway/production/v1/organizations/org/billing/credits/timeseries');
    expect(url.searchParams.get('groupBy')).toBe('workspace');
    expect(url.searchParams.get('window')).toBe('monthly');
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
});

describe('fetchContractWorkspaceIds', () => {
  const run = async (responses: Response[]) => {
    vi.stubGlobal('window', {});
    vi.stubEnv('DEV', true);
    const fetchMock = vi.fn(async () => responses.shift()!);
    vi.stubGlobal('fetch', fetchMock);
    try {
      return { ids: await fetchContractWorkspaceIds('production', 'org'), calls: fetchMock.mock.calls.map((c) => new URL(String((c as unknown[])[0]), 'http://x')) };
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  };
  const page = (ids: string[], total: number) => new Response(JSON.stringify({ workspaces: { items: ids.map((workspaceId) => ({ workspaceId })), total } }), { status: 200 });

  it('returns no Workspaces for an Organization without a contract (404)', async () => {
    const { ids } = await run([new Response('{"message":"Not Found"}', { status: 404 })]);
    expect(ids).toEqual([]);
  });

  it('reads Workspace IDs and pages through large Organizations', async () => {
    const first = Array.from({ length: 100 }, (_, i) => `ws${i}`);
    const { ids, calls } = await run([page(first, 101), page(['ws100'], 101)]);
    expect(ids).toHaveLength(101);
    expect(calls[0].pathname).toBe('/gateway/production/v1/organizations/org/billing/credits/stats');
    expect(calls[0].searchParams.get('includeWorkspaces')).toBe('true');
    expect(calls[1].searchParams.get('offset')).toBe('100');
  });
});

describe('parseCloudHost', () => {
  it('splits workspace and organization ID', () => {
    expect(parseCloudHost('https://main-happy-otter-x1y2z3.cribl.cloud/api/v1')).toEqual({ workspace: 'main', organizationId: 'happy-otter-x1y2z3', cloudEnv: 'production' });
  });
  it('recognises staging hosts', () => {
    expect(parseCloudHost('https://default-brave-fox-a1b2c3.cribl-staging.cloud/api/v1')).toEqual({ workspace: 'default', organizationId: 'brave-fox-a1b2c3', cloudEnv: 'staging' });
  });
  it('ignores non-Cloud hosts', () => {
    expect(parseCloudHost('https://localhost:9000/api/v1')).toBeUndefined();
    expect(parseCloudHost(undefined)).toBeUndefined();
  });
});

describe('toStatementCsv', () => {
  it('aggregates lines, prices them, and escapes unsafe cells', () => {
    const csv = toStatementCsv(
      [
        { period: '2026-01', costCenterId: 'eng', workspace: 'main', product: 'Stream', credits: 60, source: 'r' },
        { period: '2026-01', costCenterId: 'eng', workspace: 'main', product: 'Stream', credits: 40, source: 'r' },
        { period: '2026-01', costCenterId: 'eng', workspace: '=cmd', product: 'Search, Lake', credits: 1, source: 'r' },
      ],
      {
        version: 1, dataSource: 'demo', cloudEnv: 'production', organizationIds: { production: '', staging: '' }, creditRate: 0.8, currency: 'USD',
        costCenters: [{ id: 'eng', name: 'Engineering', code: 'CC-100' }], rules: [], unallocatedPolicy: { mode: 'hold' },
      },
    );
    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe('period,cost_center,cost_center_code,workspace,product,credits,amount_usd');
    expect(lines).toContain("2026-01,Engineering,CC-100,'=cmd,\"Search, Lake\",1.0000,0.80");
    expect(lines).toContain('2026-01,Engineering,CC-100,main,Stream,100.0000,80.00');
  });
});
