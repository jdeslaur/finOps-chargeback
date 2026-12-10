import { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ConfigProps } from '../App';
import { ALL_PRODUCTS } from '../lib/billing/client';
import { workspaceLabel, toStatementCsv } from '../lib/chargeback/csv';
import { allocate, sumBy, validateRules } from '../lib/chargeback/engine';
import { type AllocationLine, ORG_LEVEL, UNALLOCATED } from '../lib/chargeback/types';
import { formatCredits, formatMoney, formatPercent } from '../lib/format';
import { formatMonth, recentMonths } from '../lib/usage';
import { useMonthlyUsage } from './useMonthlyUsage';

const MONTHS = recentMonths(12);

function download(filename: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function ReportPage({ config }: ConfigProps) {
  // Default to the last closed month; the current month is still accruing.
  const [period, setPeriod] = useState(MONTHS[1]);
  const [expanded, setExpanded] = useState<string>();
  const usage = useMonthlyUsage(config, [period]);

  const result = useMemo(() => (usage.records ? allocate(usage.records, config) : undefined), [usage.records, config]);
  const ccName = useMemo(() => new Map(config.costCenters.map((c) => [c.id, c])), [config.costCenters]);

  const byCostCenter = useMemo(() => {
    if (!result) return [];
    return [...sumBy(result.lines, (l) => l.costCenterId)].sort((a, b) => b[1] - a[1]);
  }, [result]);

  const byWorkspace = useMemo(() => {
    if (!usage.records) return [];
    const totals = new Map<string, number>();
    for (const r of usage.records) totals.set(r.workspace, (totals.get(r.workspace) ?? 0) + r.credits);
    return [...totals].sort((a, b) => b[1] - a[1]);
  }, [usage.records]);

  // Use only valid rules so this table agrees with the allocation above.
  const usableRules = useMemo(() => validateRules(config).usable, [config]);
  const ruleFor = (workspace: string) =>
    usableRules.find((r) => r.dimension === 'workspace' && r.match === workspace) ??
    usableRules.find((r) => r.dimension === 'workspace' && r.match === '*');

  const onlyOrgLevel = byWorkspace.length > 0 && byWorkspace.every(([ws]) => ws === ORG_LEVEL);
  const money = (credits: number) => formatMoney(credits * config.creditRate, config.currency);

  return (
    <div className="page">
      <div className="toolbar">
        <label className="field-inline">
          Billing period
          <select value={period} onChange={(e) => { setPeriod(e.target.value); setExpanded(undefined); }}>
            {MONTHS.map((m, i) => (
              <option key={m} value={m}>{formatMonth(m)}{i === 0 ? ' (in progress)' : ''}</option>
            ))}
          </select>
        </label>
        <button
          className="btn"
          disabled={!result || result.lines.length === 0}
          onClick={() => result && download(`chargeback-${period}.csv`, toStatementCsv(result.lines, config))}
        >
          Export CSV
        </button>
      </div>

      {usage.error && <div className="alert alert-error">{usage.error}</div>}
      {usage.loading && <div className="muted">Loading usage…</div>}

      {config.costCenters.length === 0 && (
        <div className="alert alert-info">
          No cost centers yet. <Link to="/settings">Add cost centers and assign Workspaces</Link> to start allocating usage.
        </div>
      )}

      {config.dataSource === 'billingApi' && !usage.loading && !usage.error && usage.records?.length === 0 && (
        <div className="alert alert-info">
          The billing API reported no credit consumption for {formatMonth(period)}. Organizations without a
          contract (for example, free tier) show zero here. Switch to demo data in Settings to try out the report.
        </div>
      )}

      {onlyOrgLevel && (
        <div className="alert alert-warn">
          The billing API didn’t attribute any of this period’s usage to a Workspace. This is expected for months
          before your contract started. It is all reported as Organization-level. Assign it with a rule for
          “Organization-level” or the “*” catch-all in Settings.
        </div>
      )}

      {result?.warnings.map((w, i) => (
        <div key={i} className="alert alert-warn">{w.message}</div>
      ))}

      {result && !usage.loading && (
        <>
          <section className="cards">
            <div className="card">
              <div className="card-label">Total consumption</div>
              <div className="card-value">{formatCredits(result.totalCredits)} credits</div>
              <div className="card-sub">{money(result.totalCredits)}</div>
            </div>
            <div className="card">
              <div className="card-label">Allocated</div>
              <div className="card-value">{result.totalCredits ? formatPercent(result.allocatedCredits / result.totalCredits) : '—'}</div>
              <div className="card-sub">{money(result.allocatedCredits)}</div>
            </div>
            <div className={`card ${result.unallocatedCredits > 0 ? 'card-warn' : ''}`}>
              <div className="card-label">Unallocated</div>
              <div className="card-value">{formatCredits(result.unallocatedCredits)} credits</div>
              <div className="card-sub">{money(result.unallocatedCredits)}</div>
            </div>
            <div className="card">
              <div className="card-label">Credit rate</div>
              <div className="card-value">{formatMoney(config.creditRate, config.currency)}</div>
              <div className="card-sub">per credit</div>
            </div>
          </section>

          <section>
            <h2>By cost center</h2>
            <table className="table">
              <thead>
                <tr>
                  <th>Cost center</th><th>Code</th><th className="num">Credits</th><th className="num">Amount</th><th className="num">Share</th>
                </tr>
              </thead>
              <tbody>
                {byCostCenter.length === 0 && (
                  <tr><td colSpan={5} className="muted">No usage for this period.</td></tr>
                )}
                {byCostCenter.map(([ccId, credits]) => {
                  const cc = ccName.get(ccId);
                  const open = expanded === ccId;
                  return (
                    <Fragment key={ccId}>
                      <tr className={`row-click ${ccId === UNALLOCATED ? 'row-warn' : ''}`} onClick={() => setExpanded(open ? undefined : ccId)}>
                        <td><span className="caret">{open ? '▾' : '▸'}</span>{cc?.name ?? 'Unallocated'}</td>
                        <td className="muted">{cc?.code ?? ''}</td>
                        <td className="num">{formatCredits(credits)}</td>
                        <td className="num">{money(credits)}</td>
                        <td className="num">{result.totalCredits ? formatPercent(credits / result.totalCredits) : '—'}</td>
                      </tr>
                      {open && <DetailRows lines={result.lines.filter((l) => l.costCenterId === ccId)} money={money} />}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </section>

          <section>
            <h2>By Workspace</h2>
            <table className="table">
              <thead>
                <tr><th>Workspace</th><th>Charged to</th><th className="num">Credits</th><th className="num">Amount</th></tr>
              </thead>
              <tbody>
                {byWorkspace.map(([ws, credits]) => {
                  const rule = ruleFor(ws);
                  return (
                    <tr key={ws}>
                      <td>{workspaceLabel(ws)}</td>
                      <td>
                        {rule
                          ? rule.splits.map((s) => `${ccName.get(s.costCenterId)?.name ?? '?'} ${s.percent}%`).join(', ') + (rule.match === '*' ? ' (catch-all)' : '')
                          : config.unallocatedPolicy.mode === 'costCenter' && ccName.has(config.unallocatedPolicy.costCenterId)
                            ? <span className="muted">{ccName.get(config.unallocatedPolicy.costCenterId)?.name} (unallocated policy) — <Link to="/settings">assign</Link></span>
                            : config.unallocatedPolicy.mode === 'proportional'
                              ? <span className="muted">Spread proportionally (unallocated policy) — <Link to="/settings">assign</Link></span>
                              : <span className="text-warn">Not assigned — <Link to="/settings">assign</Link></span>}
                      </td>
                      <td className="num">{formatCredits(credits)}</td>
                      <td className="num">{money(credits)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        </>
      )}
    </div>
  );
}

function DetailRows({ lines, money }: { lines: AllocationLine[]; money: (c: number) => string }) {
  const rows = [...sumBy(lines, (l) => `${l.workspace}\u0000${l.product}`)].sort((a, b) => b[1] - a[1]);
  return (
    <>
      {rows.map(([key, credits]) => {
        const [ws, product] = key.split('\u0000');
        return (
          <tr key={key} className="row-detail">
            <td>{workspaceLabel(ws)}{product && product !== ALL_PRODUCTS ? ` · ${product}` : ''}</td>
            <td />
            <td className="num">{formatCredits(credits)}</td>
            <td className="num">{money(credits)}</td>
            <td />
          </tr>
        );
      })}
    </>
  );
}
