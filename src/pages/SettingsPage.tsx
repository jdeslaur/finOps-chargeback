import { useEffect, useMemo, useState } from 'react';
import type { ConfigProps } from '../App';
import { useConfirm } from '../components/useConfirm';
import { ensureBillingToken, getCredentialUpdatedAt, saveBillingCredential } from '../lib/billing/auth';
import { fetchCreditsTimeseries, fetchWorkspaces } from '../lib/billing/client';
import { newId } from '../lib/chargeback/config';
import { workspaceLabel } from '../lib/chargeback/csv';
import { splitTotal } from '../lib/chargeback/engine';
import { type AllocationRule, type ChargebackConfig, type CostCenter, ORG_LEVEL, type UnallocatedPolicy } from '../lib/chargeback/types';
import { getCriblApiUrl, parseCloudHost } from '../lib/env';
import { monthRange, recentMonths } from '../lib/usage';
import { useMonthlyUsage } from './useMonthlyUsage';

export default function SettingsPage({ config, onSave }: ConfigProps) {
  const [draft, setDraft] = useState<ChargebackConfig>(config);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string }>();
  const [confirm, confirmDialog] = useConfirm();
  const comparable = (c: ChargebackConfig) => JSON.stringify({ ...c, updatedAt: undefined, updatedBy: undefined });
  const dirty = comparable(draft) !== comparable(config);
  const detected = parseCloudHost(getCriblApiUrl());

  // Discover Workspaces from the last two months of usage (current month may be sparse).
  const usage = useMonthlyUsage(draft, recentMonths(2));
  // Also list the Organization's Workspaces directly, so rules can be set up before usage arrives.
  const [orgWorkspaces, setOrgWorkspaces] = useState<string[]>([]);
  const { dataSource, organizationId } = draft;
  useEffect(() => {
    if (dataSource !== 'billingApi' || !organizationId) return;
    const controller = new AbortController();
    fetchWorkspaces(organizationId, controller.signal).then(
      (list) => setOrgWorkspaces(list.map((w) => w.workspaceId)),
      () => setOrgWorkspaces([]),
    );
    return () => controller.abort();
  }, [dataSource, organizationId]);
  const discovered = useMemo(() => {
    const set = new Set([
      ...(usage.records ?? []).map((r) => r.workspace),
      ...(dataSource === 'billingApi' ? orgWorkspaces : []),
    ]);
    return [...set].sort((a, b) => (a === ORG_LEVEL ? 1 : b === ORG_LEVEL ? -1 : a.localeCompare(b)));
  }, [usage.records, orgWorkspaces, dataSource]);
  const assigned = new Set(draft.rules.map((r) => r.match));
  const unassigned = discovered.filter((ws) => !assigned.has(ws));

  const update = (patch: Partial<ChargebackConfig>) => setDraft((d) => ({ ...d, ...patch }));
  const updateCostCenter = (id: string, patch: Partial<CostCenter>) =>
    update({ costCenters: draft.costCenters.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
  const updateRule = (id: string, patch: Partial<AllocationRule>) =>
    update({ rules: draft.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
  const addRule = (match: string) =>
    update({
      rules: [
        ...draft.rules,
        { id: newId('rule'), dimension: 'workspace', match, splits: draft.costCenters[0] ? [{ costCenterId: draft.costCenters[0].id, percent: 100 }] : [] },
      ],
    });

  const ccLabel = (c: CostCenter) => c.name || 'Unnamed cost center';

  const removeCostCenter = async (c: CostCenter) => {
    const affected = draft.rules.filter((r) => r.splits.some((s) => s.costCenterId === c.id));
    const ok = await confirm({
      title: `Remove cost center “${ccLabel(c)}”?`,
      body: affected.length
        ? <>It is used by {affected.length} Workspace rule{affected.length > 1 ? 's' : ''} ({affected.map((r) => workspaceLabel(r.match) || '(blank)').join(', ')}). Its splits will be removed, and those rules will stop allocating until their splits add up to 100% again.</>
        : <>No rules use it.</>,
      confirmLabel: 'Remove cost center',
    });
    if (!ok) return;
    update({
      costCenters: draft.costCenters.filter((x) => x.id !== c.id),
      rules: draft.rules.map((r) => ({ ...r, splits: r.splits.filter((s) => s.costCenterId !== c.id) })),
    });
  };

  const removeRule = async (rule: AllocationRule) => {
    const ok = await confirm({
      title: `Remove the rule for “${workspaceLabel(rule.match) || '(blank)'}”?`,
      body: <>Usage from this Workspace will be handled by the catch-all rule or the unallocated-usage setting.</>,
      confirmLabel: 'Remove rule',
    });
    if (ok) update({ rules: draft.rules.filter((r) => r.id !== rule.id) });
  };

  const discard = async () => {
    const ok = await confirm({ title: 'Discard unsaved changes?', body: <>Your edits on this page will be lost.</>, confirmLabel: 'Discard changes', irreversible: true });
    if (ok) setDraft(config);
  };

  const save = async () => {
    const ok = await confirm({
      title: 'Save chargeback settings?',
      body: (
        <>
          This replaces the saved settings for everyone who uses this app: {draft.costCenters.length} cost center
          {draft.costCenters.length === 1 ? '' : 's'}, {draft.rules.length} Workspace rule{draft.rules.length === 1 ? '' : 's'}.
          Reports for every billing period are recalculated with the new rules.
        </>
      ),
      confirmLabel: 'Save settings',
    });
    if (!ok) return;
    setSaving(true);
    setMessage(undefined);
    try {
      setDraft(await onSave(draft));
      setMessage({ kind: 'ok', text: 'Settings saved.' });
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page settings">
      <div className="toolbar sticky">
        <span className="muted">
          {dirty ? 'Unsaved changes' : 'All changes saved'}
          {config.updatedAt && ` · Last saved ${new Date(config.updatedAt).toLocaleString()}${config.updatedBy ? ` by ${config.updatedBy}` : ''}`}
        </span>
        <div className="toolbar-actions">
          <button className="btn btn-secondary" disabled={!dirty || saving} onClick={discard}>Discard</button>
          <button className="btn" disabled={!dirty || saving} onClick={save}>{saving ? 'Saving…' : 'Save settings'}</button>
        </div>
      </div>
      {message && <div className={`alert ${message.kind === 'ok' ? 'alert-ok' : 'alert-error'}`}>{message.text}</div>}

      <section className="panel">
        <h2>Billing data</h2>
        <div className="radio-row">
          <label><input type="radio" checked={draft.dataSource === 'billingApi'} onChange={() => update({ dataSource: 'billingApi' })} /> Cribl.Cloud Billing API</label>
          <label><input type="radio" checked={draft.dataSource === 'demo'} onChange={() => update({ dataSource: 'demo' })} /> Demo data</label>
        </div>
        <div className="grid-2">
          <label className="field">
            Organization ID
            <input value={draft.organizationId} placeholder="e.g. happy-otter-x1y2z3" onChange={(e) => update({ organizationId: e.target.value.trim() })} />
            <span className="hint">{detected ? `Detected from this Workspace: ${detected.organizationId}` : 'Find it in Cribl.Cloud under Organization settings.'}</span>
          </label>
          <label className="field">
            Price per credit ({draft.currency})
            <input type="number" min={0} step={0.0001} value={draft.creditRate} onChange={(e) => update({ creditRate: Math.max(0, Number(e.target.value) || 0) })} />
            <span className="hint">1 credit = $1 at list price. Enter your contract’s effective rate.</span>
          </label>
        </div>
        {draft.dataSource === 'billingApi' && <CredentialField organizationId={draft.organizationId} confirm={confirm} />}
        {usage.error && draft.dataSource === 'billingApi' && <div className="alert alert-error">{usage.error}</div>}
      </section>

      <section className="panel">
        <h2>Cost centers</h2>
        <table className="table">
          <thead><tr><th>Name</th><th>Code</th><th>Owner</th><th /></tr></thead>
          <tbody>
            {draft.costCenters.length === 0 && <tr><td colSpan={4} className="muted">No cost centers yet.</td></tr>}
            {draft.costCenters.map((c) => (
              <tr key={c.id}>
                <td><input aria-label="Cost center name" value={c.name} onChange={(e) => updateCostCenter(c.id, { name: e.target.value })} /></td>
                <td><input aria-label="Cost center code" value={c.code ?? ''} onChange={(e) => updateCostCenter(c.id, { code: e.target.value })} /></td>
                <td><input aria-label="Cost center owner" value={c.owner ?? ''} onChange={(e) => updateCostCenter(c.id, { owner: e.target.value })} /></td>
                <td>
                  <button className="btn-link danger" onClick={() => removeCostCenter(c)}>Remove</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button className="btn btn-secondary" onClick={() => update({ costCenters: [...draft.costCenters, { id: newId('cc'), name: `Cost center ${draft.costCenters.length + 1}` }] })}>
          + Add cost center
        </button>
      </section>

      <section className="panel">
        <h2>Workspace assignments</h2>
        <p className="muted">Charge each Workspace to one or more cost centers. Splits must add up to 100%. Use <code>*</code> as a catch-all for any Workspace without its own rule.</p>
        {unassigned.length > 0 && (
          <div className="chips">
            <span className="muted">Unassigned Workspaces:</span>
            {unassigned.map((ws) => (
              <button key={ws} className="chip" onClick={() => addRule(ws)}>+ {workspaceLabel(ws)}</button>
            ))}
          </div>
        )}
        {draft.rules.map((rule) => (
          <RuleEditor
            key={rule.id}
            rule={rule}
            costCenters={draft.costCenters}
            onChange={(patch) => updateRule(rule.id, patch)}
            onRemove={() => removeRule(rule)}
          />
        ))}
        <button className="btn btn-secondary" onClick={() => addRule('')}>+ Add rule</button>
      </section>

      <section className="panel">
        <h2>Unallocated usage</h2>
        <p className="muted">What happens to usage that no rule matches (including invalid rules).</p>
        <PolicyEditor policy={draft.unallocatedPolicy} costCenters={draft.costCenters} onChange={(p) => update({ unallocatedPolicy: p })} />
      </section>
      {confirmDialog}
    </div>
  );
}

function RuleEditor({ rule, costCenters, onChange, onRemove }: {
  rule: AllocationRule;
  costCenters: CostCenter[];
  onChange: (patch: Partial<AllocationRule>) => void;
  onRemove: () => void;
}) {
  const total = splitTotal(rule);
  const valid = rule.splits.length > 0 && Math.abs(total - 100) < 1e-6;
  return (
    <div className={`rule ${valid ? '' : 'rule-invalid'}`}>
      <div className="rule-head">
        <label className="field-inline">
          Workspace
          <input
            value={rule.match === ORG_LEVEL ? 'Organization-level' : rule.match}
            placeholder="Workspace ID or *"
            readOnly={rule.match === ORG_LEVEL}
            onChange={(e) => onChange({ match: e.target.value.trim() })}
          />
        </label>
        <span className={valid ? 'muted' : 'text-warn'}>Total {total}%</span>
        <button className="btn-link danger" onClick={onRemove}>Remove rule</button>
      </div>
      {rule.splits.map((split, i) => (
        <div key={i} className="split-row">
          <select
            aria-label="Cost center"
            value={split.costCenterId}
            onChange={(e) => onChange({ splits: rule.splits.map((s, j) => (j === i ? { ...s, costCenterId: e.target.value } : s)) })}
          >
            {!costCenters.some((c) => c.id === split.costCenterId) && <option value={split.costCenterId}>Select…</option>}
            {costCenters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <input
            aria-label="Percent"
            type="number" min={0} max={100} step={0.01}
            value={split.percent}
            onChange={(e) => onChange({ splits: rule.splits.map((s, j) => (j === i ? { ...s, percent: Number(e.target.value) } : s)) })}
          />
          <span>%</span>
          <button className="btn-link danger" onClick={() => onChange({ splits: rule.splits.filter((_, j) => j !== i) })}>×</button>
        </div>
      ))}
      <button
        className="btn-link"
        disabled={costCenters.length === 0}
        onClick={() => onChange({ splits: [...rule.splits, { costCenterId: costCenters[0]?.id ?? '', percent: Math.max(0, 100 - total) }] })}
      >
        + Split to another cost center
      </button>
    </div>
  );
}

function PolicyEditor({ policy, costCenters, onChange }: {
  policy: UnallocatedPolicy;
  costCenters: CostCenter[];
  onChange: (p: UnallocatedPolicy) => void;
}) {
  return (
    <div className="radio-col">
      <label><input type="radio" checked={policy.mode === 'hold'} onChange={() => onChange({ mode: 'hold' })} /> Report it as unallocated</label>
      <label><input type="radio" checked={policy.mode === 'proportional'} onChange={() => onChange({ mode: 'proportional' })} /> Spread it across cost centers in proportion to their allocated usage</label>
      <label>
        <input
          type="radio"
          checked={policy.mode === 'costCenter'}
          disabled={costCenters.length === 0}
          onChange={() => costCenters[0] && onChange({ mode: 'costCenter', costCenterId: costCenters[0].id })}
        /> Charge it to
        <select
          disabled={policy.mode !== 'costCenter'}
          value={policy.mode === 'costCenter' ? policy.costCenterId : ''}
          onChange={(e) => onChange({ mode: 'costCenter', costCenterId: e.target.value })}
        >
          {policy.mode !== 'costCenter' && <option value="">a cost center…</option>}
          {costCenters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
    </div>
  );
}

/**
 * Write-only API Credential entry. The encoded pair goes to KV; proxies.yml injects it on
 * token requests, and the app refreshes bearer tokens itself (see lib/billing/auth.ts).
 */
function CredentialField({ organizationId, confirm }: {
  organizationId: string;
  confirm: ReturnType<typeof useConfirm>[0];
}) {
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [updatedAt, setUpdatedAt] = useState<string>();
  const [status, setStatus] = useState<{ kind: 'ok' | 'error' | 'pending'; text: string }>();

  useEffect(() => {
    getCredentialUpdatedAt().then(setUpdatedAt, () => undefined);
  }, []);

  const save = async () => {
    if (updatedAt) {
      const ok = await confirm({
        title: 'Replace the billing API credential?',
        body: <>The credential saved on {new Date(updatedAt).toLocaleString()} will be overwritten, and the app will request a new token with the new one.</>,
        confirmLabel: 'Replace credential',
        irreversible: true,
      });
      if (!ok) return;
    }
    try {
      await saveBillingCredential(clientId, clientSecret);
      setClientId('');
      setClientSecret('');
      setUpdatedAt(new Date().toISOString());
      setStatus({ kind: 'ok', text: 'Credential saved. Use Test connection to check it.' });
    } catch (e) {
      setStatus({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    }
  };

  const test = async () => {
    setStatus({ kind: 'pending', text: 'Testing…' });
    try {
      await ensureBillingToken(true);
      const { start, end } = monthRange(recentMonths(1)[0]);
      await fetchCreditsTimeseries({ organizationId, window: 'monthly', startingOn: start, endingBefore: end });
      setStatus({ kind: 'ok', text: 'Connected to the Billing API.' });
    } catch (e) {
      setStatus({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div className="field">
      Billing API credential
      <div className="inline">
        <input aria-label="Client ID" autoComplete="off" value={clientId} placeholder="Client ID" onChange={(e) => setClientId(e.target.value)} />
        <input aria-label="Client Secret" type="password" autoComplete="new-password" value={clientSecret} placeholder="Client Secret" onChange={(e) => setClientSecret(e.target.value)} />
        <button className="btn btn-secondary" disabled={!clientId.trim() || !clientSecret.trim()} onClick={save}>Save credential</button>
        <button className="btn btn-secondary" disabled={!organizationId || status?.kind === 'pending'} onClick={test}>Test connection</button>
      </div>
      <span className="hint">
        Create an API Credential with the Billing Reader role in Cribl.Cloud. It is saved to this app’s KV store, never
        displayed again, and used only by the platform proxy; tokens are refreshed automatically.{' '}
        {updatedAt ? `Credential last updated ${new Date(updatedAt).toLocaleString()}.` : 'No credential saved yet.'}
      </span>
      {status && (
        <span className={status.kind === 'error' ? 'text-error' : status.kind === 'ok' ? 'text-ok' : 'muted'}>{status.text}</span>
      )}
    </div>
  );
}
