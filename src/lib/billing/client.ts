import { getGatewayBaseUrl } from '../env';
import { CLOUD_ENVS, type CloudEnv } from '../../../shared/cloudEnv';
import { billingFetch } from './auth';
import { ORG_LEVEL, type UsageRecord } from '../chargeback/types';

/**
 * Cribl.Cloud management-plane Billing API.
 * Docs: https://docs.cribl.io/cribl-as-code/api-billing-monthly-daily-consumption
 * Reference (groupBy / workspaceIds): https://docs.cribl.io/cribl-as-code/api-reference/management-plane.md
 *
 * In production, `fetch('https://gateway.cribl.cloud/...')` is rewritten by the Cribl app
 * proxy, which injects the bearer token from KV (see auth.ts and config/proxies.yml).
 * Requires an API Credential with Billing Reader, Admin, or Owner (commercial Cloud only).
 */

export type BillingWindow = 'monthly' | 'daily';
/** `workspace` makes each dimension a Workspace ID instead of a product. */
export type BillingGrouping = 'product' | 'workspace';

/** Product label for Workspace-grouped usage: the API does not split a Workspace's credits by product. */
export const ALL_PRODUCTS = 'All products';

export interface TimeseriesDimension {
  /** Product (default grouping) or Workspace ID (`groupBy=workspace`). */
  dimension: string;
  credits: number;
}

export interface TimeseriesItem {
  date: string;
  credits: number;
  dimensions?: TimeseriesDimension[];
}

export interface TimeseriesResponse {
  items: TimeseriesItem[];
  count: number;
}

export class BillingApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function fetchCreditsTimeseries(params: {
  cloudEnv: CloudEnv;
  organizationId: string;
  window: BillingWindow;
  startingOn: Date;
  endingBefore: Date;
  /** Default `product` (the API's default grouping). */
  groupBy?: BillingGrouping;
  signal?: AbortSignal;
}): Promise<TimeseriesResponse> {
  const { cloudEnv, organizationId, window, startingOn, endingBefore, groupBy = 'product', signal } = params;
  const envLabel = CLOUD_ENVS[cloudEnv].label;
  if (!organizationId) throw new BillingApiError(0, `The ${envLabel} Organization ID is not set. Add it in Settings.`);
  const query = new URLSearchParams({
    window,
    startingOn: startingOn.toISOString(),
    endingBefore: endingBefore.toISOString(),
  });
  if (groupBy === 'workspace') query.set('groupBy', 'workspace');
  const url = `${getGatewayBaseUrl(cloudEnv)}/v1/organizations/${encodeURIComponent(organizationId)}/billing/credits/timeseries?${query}`;
  const res = await billingFetch(cloudEnv, url, { headers: { Accept: 'application/json' }, signal });
  if (!res.ok) {
    const hint =
      res.status === 401 ? `${envLabel} authentication failed. Check the ${envLabel} API Credential in Settings.`
      : res.status === 403 ? `The ${envLabel} API Credential needs the Billing Reader, Admin, or Owner role.`
      : res.status === 404 ? `Organization "${organizationId}" was not found in ${envLabel}. Check the ${envLabel} Organization ID in Settings.`
      : await res.text().catch(() => '');
    throw new BillingApiError(res.status, `Billing API (${envLabel}) ${res.status}: ${hint || res.statusText}`);
  }
  return (await res.json()) as TimeseriesResponse;
}

function periodKey(date: string, window: BillingWindow): string {
  return window === 'monthly' ? date.slice(0, 7) : date.slice(0, 10);
}

/** Flatten a product-grouped timeseries response. Products aren't tied to a Workspace, so all usage is Organization-level. */
export function toUsageRecords(response: TimeseriesResponse, window: BillingWindow): UsageRecord[] {
  const records: UsageRecord[] = [];
  for (const item of response.items ?? []) {
    const period = periodKey(item.date, window);
    const dims = item.dimensions ?? [];
    if (dims.length === 0) {
      if (item.credits) records.push({ period, workspace: ORG_LEVEL, product: 'Total', credits: item.credits });
      continue;
    }
    for (const d of dims) records.push({ period, workspace: ORG_LEVEL, product: d.dimension, credits: d.credits });
  }
  return records;
}

/** Credits below this are rounding noise, not usage. */
const EPSILON = 1e-6;

/**
 * Flatten a `groupBy=workspace` response: one record per Workspace per period. Per the API
 * reference, `credits` can exceed the sum of the Workspace dimensions "because some credits
 * cannot be attributed to a Workspace"; that remainder becomes an Organization-level record so
 * totals still match the invoice.
 */
export function toWorkspaceUsageRecords(response: TimeseriesResponse, window: BillingWindow): UsageRecord[] {
  const records: UsageRecord[] = [];
  for (const item of response.items ?? []) {
    const period = periodKey(item.date, window);
    let attributed = 0;
    for (const d of item.dimensions ?? []) {
      if (!d.credits) continue;
      attributed += d.credits;
      records.push({ period, workspace: d.dimension || ORG_LEVEL, product: ALL_PRODUCTS, credits: d.credits });
    }
    const remainder = (item.credits ?? 0) - attributed;
    if (remainder > EPSILON) records.push({ period, workspace: ORG_LEVEL, product: ALL_PRODUCTS, credits: remainder });
  }
  return records;
}

export interface WorkspaceInfo {
  workspaceId: string;
  region?: string;
  leaderFQDN?: string;
  state?: string;
}

/** List the Organization's Workspaces (management plane; verified response shape). */
export async function fetchWorkspaces(cloudEnv: CloudEnv, organizationId: string, signal?: AbortSignal): Promise<WorkspaceInfo[]> {
  if (!organizationId) return [];
  const url = `${getGatewayBaseUrl(cloudEnv)}/v1/organizations/${encodeURIComponent(organizationId)}/workspaces`;
  const res = await billingFetch(cloudEnv, url, { headers: { Accept: 'application/json' }, signal });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    throw new BillingApiError(res.status, `${CLOUD_ENVS[cloudEnv].label} Workspace list HTTP ${res.status}${detail ? `: ${detail}` : res.statusText ? `: ${res.statusText}` : ''}`);
  }
  const body = (await res.json()) as { items?: WorkspaceInfo[] };
  return body.items ?? [];
}

/**
 * Workspace IDs from the current contract's stats (`stats?includeWorkspaces=true`). Lists
 * Workspaces with contract-period consumption even when the selected month has none. Returns []
 * for Organizations without a contract (the API answers 404).
 */
export async function fetchContractWorkspaceIds(cloudEnv: CloudEnv, organizationId: string, signal?: AbortSignal): Promise<string[]> {
  if (!organizationId) return [];
  const ids: string[] = [];
  const limit = 100;
  for (let offset = 0, page = 0; page < 10; offset += limit, page++) {
    const query = new URLSearchParams({ includeWorkspaces: 'true', limit: String(limit), offset: String(offset) });
    const url = `${getGatewayBaseUrl(cloudEnv)}/v1/organizations/${encodeURIComponent(organizationId)}/billing/credits/stats?${query}`;
    const res = await billingFetch(cloudEnv, url, { headers: { Accept: 'application/json' }, signal });
    if (res.status === 404) return ids;
    if (!res.ok) throw new BillingApiError(res.status, `${CLOUD_ENVS[cloudEnv].label} credit stats HTTP ${res.status}`);
    const body = (await res.json()) as { workspaces?: { items?: { workspaceId?: string }[]; total?: number } };
    const items = body.workspaces?.items ?? [];
    for (const w of items) if (w.workspaceId) ids.push(w.workspaceId);
    if (items.length < limit || ids.length >= (body.workspaces?.total ?? 0)) return ids;
  }
  return ids;
}
