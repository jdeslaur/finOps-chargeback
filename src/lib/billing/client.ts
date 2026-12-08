import { getGatewayBaseUrl } from '../env';
import { billingFetch } from './auth';
import { ORG_LEVEL, type UsageRecord } from '../chargeback/types';

/**
 * Cribl.Cloud management-plane Billing API.
 * Docs: https://docs.cribl.io/cribl-as-code/api-billing-monthly-daily-consumption
 *
 * In production, `fetch('https://gateway.cribl.cloud/...')` is rewritten by the Cribl app
 * proxy, which injects the bearer token from KV (see auth.ts and config/proxies.yml).
 * Requires an API Credential with Billing Reader, Admin, or Owner (commercial Cloud only).
 */

export type BillingWindow = 'monthly' | 'daily';

export interface TimeseriesDimension {
  dimension: string;
  credits: number;
  /**
   * Not in the published examples. The FinOps Center UI breaks usage down by Workspace, so
   * the API may expose it; we accept any of these field names if present.
   */
  workspace?: string;
  workspaceId?: string;
  workspaceName?: string;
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
  organizationId: string;
  window: BillingWindow;
  startingOn: Date;
  endingBefore: Date;
  signal?: AbortSignal;
}): Promise<TimeseriesResponse> {
  const { organizationId, window, startingOn, endingBefore, signal } = params;
  if (!organizationId) throw new BillingApiError(0, 'Organization ID is not set. Add it in Settings.');
  const query = new URLSearchParams({
    window,
    startingOn: startingOn.toISOString(),
    endingBefore: endingBefore.toISOString(),
  });
  const url = `${getGatewayBaseUrl()}/v1/organizations/${encodeURIComponent(organizationId)}/billing/credits/timeseries?${query}`;
  const res = await billingFetch(url, { headers: { Accept: 'application/json' }, signal });
  if (!res.ok) {
    const hint =
      res.status === 401 ? 'Billing API authentication failed. Check the API Credential in Settings.'
      : res.status === 403 ? 'The API Credential needs the Billing Reader, Admin, or Owner role.'
      : res.status === 404 ? 'Organization not found. Check the Organization ID in Settings.'
      : await res.text().catch(() => '');
    throw new BillingApiError(res.status, `Billing API ${res.status}: ${hint || res.statusText}`);
  }
  return (await res.json()) as TimeseriesResponse;
}

function periodKey(date: string, window: BillingWindow): string {
  return window === 'monthly' ? date.slice(0, 7) : date.slice(0, 10);
}

/** Flatten the timeseries response into UsageRecords. */
export function toUsageRecords(response: TimeseriesResponse, window: BillingWindow): UsageRecord[] {
  const records: UsageRecord[] = [];
  for (const item of response.items ?? []) {
    const period = periodKey(item.date, window);
    const dims = item.dimensions ?? [];
    if (dims.length === 0) {
      if (item.credits) records.push({ period, workspace: ORG_LEVEL, product: 'Total', credits: item.credits });
      continue;
    }
    for (const d of dims) {
      records.push({
        period,
        workspace: d.workspaceId || d.workspace || d.workspaceName || ORG_LEVEL,
        product: d.dimension,
        credits: d.credits,
      });
    }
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
export async function fetchWorkspaces(organizationId: string, signal?: AbortSignal): Promise<WorkspaceInfo[]> {
  if (!organizationId) return [];
  const url = `${getGatewayBaseUrl()}/v1/organizations/${encodeURIComponent(organizationId)}/workspaces`;
  const res = await billingFetch(url, { headers: { Accept: 'application/json' }, signal });
  if (!res.ok) throw new BillingApiError(res.status, `Workspace list ${res.status}: ${res.statusText}`);
  const body = (await res.json()) as { items?: WorkspaceInfo[] };
  return body.items ?? [];
}
