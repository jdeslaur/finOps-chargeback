import { useEffect, useMemo, useState } from 'react';
import { CLOUD_ENVS, type CloudEnv } from '../../shared/cloudEnv';
import type { ConfigProps } from '../App';
import { useConfirm } from '../components/useConfirm';
import { ensureBillingToken, getCredentialUpdatedAt, saveBillingCredential } from '../lib/billing/auth';
import { fetchContractWorkspaceIds, fetchCreditsTimeseries, fetchWorkspaces } from '../lib/billing/client';
import { STAGING_AVAILABLE } from '../lib/buildFlavor';
import { activeOrganizationId, newId } from '../lib/chargeback/config';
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
  const detected = useMemo(() => parseCloudHost(getCriblApiUrl()), []);

  // Discover Workspaces from the last two months of usage (current month may be sparse).
  const usage = useMonthlyUsage(draft, recentMonths(2));
  // Also list the Organization's Workspaces directly, so rules can be set up before usage arrives.
  const { dataSource, cloudEnv } = draft;
  const organizationId = activeOrganizationId(draft);
  const workspacesKey = `${cloudEnv}:${organizationId}`;
  const [orgWorkspacesState, setOrgWorkspacesState] = useState<{ key: string; list: string[]; error?: string }>();
  // Only show the list fetched for the current environment + org.
  const orgWorkspaces = useMemo(
    () => (orgWorkspacesState?.key === workspacesKey ? orgWorkspacesState.list : []),
    [orgWorkspacesState, workspacesKey],
  );
  useEffect(() => {
    if (dataSource !== 'billingApi' || !organizationId) return;
    const controller = new AbortController();
    const key = `${cloudEnv}:${organizationId}`;
    // Two independent sources: the Workspace list, and Workspaces in the current contract's stats
    // (404, so empty, without a contract). Either may be empty in a non-billed Organization.
    Promise.allSettled([
      fetchWorkspaces(cloudEnv, organizationId, controller.signal),
      fetchContractWorkspaceIds(cloudEnv, organizationId, controller.signal),
    ]).then(([listed, contract]) => {
      if (controller.signal.aborted) return;
      const list = [
        ...(listed.status === 'fulfilled' ? listed.value.map((w) => w.workspaceId) : []),
        ...(contract.status === 'fulfilled' ? contract.value : []),
      ];
      const error = listed.status === 'rejected' ? (listed.reason instanceof Error ? listed.reason.message : String(listed.reason)) : undefined;
      setOrgWorkspacesState({ key, list, error });
    });
    return () => controller.abort();
  }, [dataSource, cloudEnv, organizationId]);
  const discovered = useMemo(() => {
    const set = new Set([
      ...(usage.records ?? []).map((r) => r.workspace),
      ...(dataSource === 'billingApi' ? orgWorkspaces : []),
      // The Workspace this app runs in, when it belongs to the selected Organization.
      ...(dataSource === 'billingApi' && detected && detected.organizationId === organizationId ? [detected.workspace] : []),
    ]);
    return [...set].sort((a, b) => (a === ORG_LEVEL ? 1 : b === ORG_LEVEL ? -1 : a.localeCompare(b)));
  }, [usage.records, orgWorkspaces, dataSource, detected, organizationId]);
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

  /** Create a cost center and put it on one of a rule's splits, in a single draft update. */
  const createCostCenterForSplit = (ruleId: string, splitIndex: number, name: string) => {
    const cc: CostCenter = { id: newId('cc'), name: name.trim() || `Cost center ${draft.costCenters.length + 1}` };
    setDraft((d) => ({
      ...d,
      costCenters: [...d.costCenters, cc],
      rules: d.rules.map((r) =>
        r.id !== ruleId ? r : { ...r, splits: r.splits.map((sp, j) => (j === splitIndex ? { ...sp, costCenterId: cc.id } : sp)) },
      ),
    }));
  };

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
        {STAGING_AVAILABLE && draft.dataSource === 'billingApi' && (
          <EnvironmentField value={cloudEnv} detected={detected?.cloudEnv} onChange={(env) => update({ cloudEnv: env })} />
        )}
        <div className="grid-2">
          <label className="field">
            Organization ID
            <input
              value={organizationId}
              placeholder="e.g. happy-otter-x1y2z3"
              onChange={(e) => update({ organizationIds: { ...draft.organizationIds, [cloudEnv]: e.target.value.trim() } })}
            />
            <span className="hint">
              {detected?.cloudEnv === cloudEnv
                ? `Detected from this Workspace: ${detected.organizationId}`
                : `Your ${CLOUD_ENVS[cloudEnv].label} Organization ID, from Cribl.Cloud Organization settings.`}
            </span>
          </label>
          <label className="field">
            Price per credit ({draft.currency})
            <input type="number" min={0} step={0.0001} value={draft.creditRate} onChange={(e) => update({ creditRate: Math.max(0, Number(e.target.value) || 0) })} />
            <span className="hint">1 credit = $1 at list price. Enter your contract’s effective rate.</span>
          </label>
        </div>
        {draft.dataSource === 'billingApi' && (
          <CredentialField key={cloudEnv} cloudEnv={cloudEnv} organizationId={organizationId} confirm={confirm} />
        )}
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
        {dataSource === 'billingApi' && orgWorkspacesState?.key === workspacesKey && orgWorkspacesState.error && (
          <div className="alert alert-warn">
            Couldn’t list this Organization’s Workspaces ({orgWorkspacesState.error}). Workspaces with usage still appear below,
            or choose “Enter a Workspace ID…” in a rule.
          </div>
        )}
        {dataSource === 'billingApi' && !usage.loading && orgWorkspacesState?.key === workspacesKey && !discovered.some((ws) => ws !== ORG_LEVEL) && (
          <div className="alert alert-info">
            The Billing API hasn’t reported any Workspaces for this Organization yet. It lists Workspaces once they have
            billed consumption under a contract, so non-billed and free-tier Organizations show none. You can still add
            rules: choose “Enter a Workspace ID…” in a rule, or use the “*” catch-all.
          </div>
        )}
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
            workspaces={discovered}
            takenWorkspaces={draft.rules.filter((r) => r.id !== rule.id).map((r) => r.match)}
            onChange={(patch) => updateRule(rule.id, patch)}
            onCreateCostCenter={(splitIndex, name) => createCostCenterForSplit(rule.id, splitIndex, name)}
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

const NEW_COST_CENTER = '__new_cost_center__';
const CUSTOM_WORKSPACE = '__custom_workspace__';

function RuleEditor({ rule, costCenters, workspaces, takenWorkspaces, onChange, onCreateCostCenter, onRemove }: {
  rule: AllocationRule;
  costCenters: CostCenter[];
  /** Workspaces found in usage data and the Organization's Workspace list. */
  workspaces: string[];
  /** Matches already used by other rules; hidden from the dropdown so each Workspace has one rule. */
  takenWorkspaces: string[];
  onChange: (patch: Partial<AllocationRule>) => void;
  onCreateCostCenter: (splitIndex: number, name: string) => void;
  onRemove: () => void;
}) {
  const total = splitTotal(rule);
  const valid = rule.splits.length > 0 && Math.abs(total - 100) < 1e-6;
  const taken = new Set(takenWorkspaces);
  const known = workspaces.filter((ws) => ws !== ORG_LEVEL);
  const isListed = rule.match === '' || rule.match === '*' || rule.match === ORG_LEVEL || known.includes(rule.match);
  // Text entry only after the user picks "Enter a Workspace ID…". IDs that aren't in the
  // discovered list (no usage yet, or the list hasn't loaded) still show in the dropdown.
  const [customWorkspace, setCustomWorkspace] = useState(false);
  const [newCcFor, setNewCcFor] = useState<number>();
  const [newCcName, setNewCcName] = useState('');

  const addSplit = () =>
    onChange({ splits: [...rule.splits, { costCenterId: costCenters[0]?.id ?? '', percent: Math.max(0, 100 - total) }] });
  const commitNewCostCenter = (i: number) => {
    onCreateCostCenter(i, newCcName);
    setNewCcFor(undefined);
    setNewCcName('');
  };

  return (
    <div className={`rule ${valid ? '' : 'rule-invalid'}`}>
      <div className="rule-head">
        <label className="field-inline">
          Workspace
          {customWorkspace ? (
            <input
              autoFocus
              value={rule.match}
              placeholder="Workspace ID"
              onChange={(e) => onChange({ match: e.target.value.trim() })}
            />
          ) : (
            <select
              value={rule.match}
              onChange={(e) => {
                if (e.target.value === CUSTOM_WORKSPACE) {
                  setCustomWorkspace(true);
                  onChange({ match: '' });
                } else {
                  onChange({ match: e.target.value });
                }
              }}
            >
              {rule.match === '' && <option value="">Select a Workspace…</option>}
              {!isListed && <option value={rule.match}>{rule.match} (no usage found yet)</option>}
              {known.length > 0 && (
                <optgroup label="Workspaces">
                  {known.filter((ws) => ws === rule.match || !taken.has(ws)).map((ws) => <option key={ws} value={ws}>{ws}</option>)}
                </optgroup>
              )}
              <optgroup label="Other">
                {(rule.match === ORG_LEVEL || !taken.has(ORG_LEVEL)) && <option value={ORG_LEVEL}>Organization-level (not tied to a Workspace)</option>}
                {(rule.match === '*' || !taken.has('*')) && <option value="*">* All other Workspaces (catch-all)</option>}
                <option value={CUSTOM_WORKSPACE}>Enter a Workspace ID…</option>
              </optgroup>
            </select>
          )}
        </label>
        {customWorkspace && (
          <button className="btn-link" onClick={() => { setCustomWorkspace(false); onChange({ match: '' }); }}>Choose from list</button>
        )}
        {rule.match && taken.has(rule.match) && <span className="text-warn">Another rule already covers this Workspace.</span>}
        <span className={valid ? 'muted' : 'text-warn'}>Total {total}%</span>
        <button className="btn-link danger" onClick={onRemove}>Remove rule</button>
      </div>
      {rule.splits.map((split, i) => (
        <div key={i} className="split-row">
          {newCcFor === i ? (
            <>
              <input
                autoFocus
                className="new-cc"
                aria-label="New cost center name"
                placeholder="New cost center name"
                value={newCcName}
                onChange={(e) => setNewCcName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitNewCostCenter(i);
                  if (e.key === 'Escape') setNewCcFor(undefined);
                }}
              />
              <button className="btn btn-secondary" disabled={!newCcName.trim()} onClick={() => commitNewCostCenter(i)}>Add</button>
              <button className="btn-link" onClick={() => setNewCcFor(undefined)}>Cancel</button>
            </>
          ) : (
            <select
              aria-label="Cost center"
              value={split.costCenterId}
              onChange={(e) => {
                if (e.target.value === NEW_COST_CENTER) {
                  setNewCcName('');
                  setNewCcFor(i);
                  return;
                }
                onChange({ splits: rule.splits.map((s, j) => (j === i ? { ...s, costCenterId: e.target.value } : s)) });
              }}
            >
              {!costCenters.some((c) => c.id === split.costCenterId) && <option value={split.costCenterId}>Select a cost center…</option>}
              {costCenters.map((c) => <option key={c.id} value={c.id}>{c.name || 'Unnamed cost center'}</option>)}
              <option value={NEW_COST_CENTER}>+ New cost center…</option>
            </select>
          )}
          <input
            aria-label="Percent"
            type="number" min={0} max={100} step={0.01}
            value={split.percent}
            onChange={(e) => onChange({ splits: rule.splits.map((s, j) => (j === i ? { ...s, percent: Number(e.target.value) } : s)) })}
          />
          <span>%</span>
          <button className="btn-link danger" aria-label="Remove cost center from this Workspace" onClick={() => onChange({ splits: rule.splits.filter((_, j) => j !== i) })}>×</button>
        </div>
      ))}
      <button className="btn-link" onClick={addSplit}>+ Add cost center</button>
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
function CredentialField({ cloudEnv, organizationId, confirm }: {
  cloudEnv: CloudEnv;
  organizationId: string;
  confirm: ReturnType<typeof useConfirm>[0];
}) {
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [updatedAt, setUpdatedAt] = useState<string>();
  const [status, setStatus] = useState<{ kind: 'ok' | 'error' | 'pending'; text: string }>();

  useEffect(() => {
    getCredentialUpdatedAt(cloudEnv).then(setUpdatedAt, () => undefined);
  }, [cloudEnv]);

  const save = async () => {
    if (updatedAt) {
      const ok = await confirm({
        title: `Replace the ${CLOUD_ENVS[cloudEnv].label} billing API credential?`,
        body: <>The credential saved on {new Date(updatedAt).toLocaleString()} will be overwritten, and the app will request a new token with the new one.</>,
        confirmLabel: 'Replace credential',
        irreversible: true,
      });
      if (!ok) return;
    }
    try {
      await saveBillingCredential(cloudEnv, clientId, clientSecret);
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
      await ensureBillingToken(cloudEnv, true);
      const { start, end } = monthRange(recentMonths(1)[0]);
      // Same request the report makes, so a pass here means the report will load.
      await fetchCreditsTimeseries({ cloudEnv, organizationId, window: 'monthly', startingOn: start, endingBefore: end, groupBy: 'workspace' });
      setStatus({ kind: 'ok', text: `Connected to the ${CLOUD_ENVS[cloudEnv].label} Billing API (${CLOUD_ENVS[cloudEnv].domain}).` });
    } catch (e) {
      setStatus({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div className="field">
      {CLOUD_ENVS[cloudEnv].label} billing API credential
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

/** Which Cribl.Cloud the Billing API calls go to. Each environment keeps its own credential and Organization ID. */
function EnvironmentField({ value, detected, onChange }: {
  value: CloudEnv;
  detected?: CloudEnv;
  onChange: (env: CloudEnv) => void;
}) {
  return (
    <div className="field">
      Cribl.Cloud environment
      <div className="radio-row">
        {(Object.keys(CLOUD_ENVS) as CloudEnv[]).map((env) => (
          <label key={env}>
            <input type="radio" name="cloud-env" checked={value === env} onChange={() => onChange(env)} />
            {CLOUD_ENVS[env].label} <span className="muted">({CLOUD_ENVS[env].domain})</span>
          </label>
        ))}
      </div>
      <span className="hint">
        {detected ? `This Workspace runs in ${CLOUD_ENVS[detected].label}. ` : ''}
        Production is the default. Each environment keeps its own Organization ID and API Credential, so you can switch without re-entering them.
      </span>
      {detected && detected !== value && (
        <span className="text-warn">
          This Workspace is in {CLOUD_ENVS[detected].label}; billing calls go to {CLOUD_ENVS[value].label}. Select{' '}
          {CLOUD_ENVS[detected].label} to use this Workspace’s own billing data.
        </span>
      )}
    </div>
  );
}
