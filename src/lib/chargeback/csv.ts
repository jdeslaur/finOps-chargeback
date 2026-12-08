import { type AllocationLine, type ChargebackConfig, ORG_LEVEL, UNALLOCATED } from './types';

function cell(value: string | number): string {
  const s = String(value);
  // Quote everything containing separators/quotes; neutralize spreadsheet formula injection.
  const isNumeric = /^-?\d+(\.\d+)?$/.test(s);
  const safe = !isNumeric && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function workspaceLabel(workspace: string): string {
  return workspace === ORG_LEVEL ? 'Organization-level' : workspace;
}

/** Chargeback statement CSV: one row per period × cost center × workspace × product. */
export function toStatementCsv(lines: AllocationLine[], config: ChargebackConfig): string {
  const ccById = new Map(config.costCenters.map((c) => [c.id, c]));
  const grouped = new Map<string, { line: AllocationLine; credits: number }>();
  for (const line of lines) {
    const key = [line.period, line.costCenterId, line.workspace, line.product].join('\u0000');
    const entry = grouped.get(key);
    if (entry) entry.credits += line.credits;
    else grouped.set(key, { line, credits: line.credits });
  }

  const header = ['period', 'cost_center', 'cost_center_code', 'workspace', 'product', 'credits', `amount_${config.currency.toLowerCase()}`];
  const rows = [...grouped.values()]
    .sort((a, b) =>
      a.line.period.localeCompare(b.line.period) ||
      a.line.costCenterId.localeCompare(b.line.costCenterId) ||
      a.line.workspace.localeCompare(b.line.workspace) ||
      a.line.product.localeCompare(b.line.product))
    .map(({ line, credits }) => {
      const cc = line.costCenterId === UNALLOCATED ? undefined : ccById.get(line.costCenterId);
      return [
        line.period,
        cc?.name ?? 'Unallocated',
        cc?.code ?? '',
        workspaceLabel(line.workspace),
        line.product,
        credits.toFixed(4),
        (credits * config.creditRate).toFixed(2),
      ].map(cell).join(',');
    });
  return [header.join(','), ...rows].join('\n') + '\n';
}
