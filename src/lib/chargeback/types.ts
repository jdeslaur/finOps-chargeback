import type { CloudEnv } from '../../../shared/cloudEnv';

/**
 * Chargeback domain model.
 *
 * Usage arrives as normalized `UsageRecord`s (credits per period × workspace × product).
 * `AllocationRule`s map a value of a `Dimension` to one or more cost centers by percentage.
 * Adding a new chargeback "situation" = adding a Dimension + a matcher in engine.ts.
 */

/** Dimensions a rule can match on. Start with workspace; extend later. */
export type Dimension = 'workspace';
// Planned: | 'workerGroup' | 'product' | 'tag'

export const DIMENSION_LABELS: Record<Dimension, string> = {
  workspace: 'Workspace',
};

/** Key used for usage the billing API reports at Organization level (no Workspace). */
export const ORG_LEVEL = '__org__';

export interface UsageRecord {
  /** Billing period, `YYYY-MM` (monthly) or `YYYY-MM-DD` (daily). */
  period: string;
  /** Workspace ID, or ORG_LEVEL when usage isn't attributed to a Workspace. */
  workspace: string;
  /** Product / billing dimension, e.g. Stream, Search, Lake, Infrastructure. */
  product: string;
  credits: number;
}

export interface CostCenter {
  id: string;
  name: string;
  /** Optional GL / cost-center code exported on statements. */
  code?: string;
  owner?: string;
}

export interface Split {
  costCenterId: string;
  /** 0–100. Splits on a rule must sum to 100. */
  percent: number;
}

export interface AllocationRule {
  id: string;
  dimension: Dimension;
  /** Exact value to match (e.g. a Workspace ID). `*` matches anything not matched elsewhere. */
  match: string;
  splits: Split[];
  note?: string;
}

export type UnallocatedPolicy =
  | { mode: 'hold' }
  | { mode: 'proportional' }
  | { mode: 'costCenter'; costCenterId: string };

export type DataSource = 'billingApi' | 'demo';

export interface ChargebackConfig {
  version: 1;
  dataSource: DataSource;
  /** Which Cribl.Cloud the Billing API calls go to (production cribl.cloud or staging). */
  cloudEnv: CloudEnv;
  /** Organization ID per environment; a staging org never shares an ID with production. */
  organizationIds: Record<CloudEnv, string>;
  /** Effective price of one credit in `currency` (contract discounts make this < 1 list). */
  creditRate: number;
  currency: string;
  costCenters: CostCenter[];
  rules: AllocationRule[];
  unallocatedPolicy: UnallocatedPolicy;
  /** Audit trail: when and by whom (Cribl username) settings were last saved. */
  updatedAt?: string;
  updatedBy?: string;
}

export const UNALLOCATED = '__unallocated__';

export interface AllocationLine {
  period: string;
  /** Cost center ID, or UNALLOCATED. */
  costCenterId: string;
  workspace: string;
  product: string;
  credits: number;
  /** ID of the rule that produced this line, or how it got here. */
  source: string;
}

export interface AllocationWarning {
  ruleId?: string;
  message: string;
}

export interface AllocationResult {
  lines: AllocationLine[];
  totalCredits: number;
  allocatedCredits: number;
  unallocatedCredits: number;
  warnings: AllocationWarning[];
}
