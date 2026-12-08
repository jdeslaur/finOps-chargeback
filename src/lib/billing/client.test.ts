import { describe, expect, it } from 'vitest';
import { ORG_LEVEL } from '../chargeback/types';
import { toUsageRecords } from './client';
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

  it('picks up a Workspace field when the API provides one', () => {
    const records = toUsageRecords({
      count: 1,
      items: [{ date: '2026-01-05T00:00:00.000Z', credits: 10, dimensions: [{ dimension: 'Stream', credits: 10, workspaceId: 'main' }] }],
    }, 'daily');
    expect(records[0]).toMatchObject({ period: '2026-01-05', workspace: 'main' });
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

describe('parseCloudHost', () => {
  it('splits workspace and organization ID', () => {
    expect(parseCloudHost('https://main-happy-otter-x1y2z3.cribl.cloud/api/v1')).toEqual({ workspace: 'main', organizationId: 'happy-otter-x1y2z3' });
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
        version: 1, dataSource: 'demo', organizationId: '', creditRate: 0.8, currency: 'USD',
        costCenters: [{ id: 'eng', name: 'Engineering', code: 'CC-100' }], rules: [], unallocatedPolicy: { mode: 'hold' },
      },
    );
    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe('period,cost_center,cost_center_code,workspace,product,credits,amount_usd');
    expect(lines).toContain("2026-01,Engineering,CC-100,'=cmd,\"Search, Lake\",1.0000,0.80");
    expect(lines).toContain('2026-01,Engineering,CC-100,main,Stream,100.0000,80.00');
  });
});
