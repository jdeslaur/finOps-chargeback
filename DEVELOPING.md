# Developing FinOps Chargeback

`README.md` is the customer-facing Marketplace listing. This file is for developers. Platform conventions are in `AGENTS.md`.

## Commands

```bash
npm install
npm run dev        # Vite dev server; demo data unless the Billing API is configured
npm test           # Vitest: allocation engine, billing parser/auth, KV, CSV
npm run lint
npm run typecheck
npm run build      # tsc -b, vite build, then `apps build` (bundles backend/ into backend-build/)
npm run package    # `apps package`: build + build/<name>-<version>.tgz (bumps the patch version)
```

To use live billing data in `npm run dev`, copy `.env.example` to `.env.local` and set `CRIBL_CLIENT_ID` and `CRIBL_CLIENT_SECRET` (a Billing Reader credential). The Vite server proxies `/gateway/production` to `gateway.cribl.cloud` and `/gateway/staging` to `gateway.cribl-staging.cloud`, adding a token server-side. For staging, also set `CRIBL_STAGING_CLIENT_ID` and `CRIBL_STAGING_CLIENT_SECRET`. Without platform globals, settings fall back to `localStorage`. That fallback is dev-only, because the app iframe has no browser storage.

## Layout

```
src/lib/chargeback/   types, allocation engine, config (KV), CSV export
src/lib/billing/      Billing API client, KV-driven auth, demo data
src/lib/kv.ts         KV store client (encrypted writes for secrets)
backend/              billing-token endpoint (server-side token refresh) + tests
src/pages/            Report and Settings screens
src/components/       Confirmation dialog for volatile actions
src/host-theme.ts     Follows the Cribl shell's light/dark theme
shared/cloudEnv.ts    production/staging hosts and KV key names (shared by UI and backend)
config/proxies.yml    login.* + gateway.* for cribl.cloud and cribl-staging.cloud, credentials injected from KV
config/policies.yml   no product API grants (strict / policiesOnly mode)
config/backend.yml    backend endpoint declaration
config/schedules.yml  12-hourly token refresh
```

## Billing API auth

All credentials live in the app's KV store and are injected server-side by `proxies.yml`:

| KV key | Encrypted | Written by | Used by |
|---|---|---|---|
| `billingClientBasic` | yes | Settings (or an admin) | `login.cribl.cloud`: `Authorization: Basic …` |
| `billingToken` | yes | `billing-token` backend endpoint | `gateway.cribl.cloud`: `Authorization: Bearer …` |
| `billingTokenExpiresAt` | no | `billing-token` backend endpoint | refresh timing |
| `billingClientUpdatedAt` | no | Settings | display only |

Token refresh runs in the **`billing-token` backend endpoint** (`backend/billingToken.ts`, declared in `config/backend.yml`):

- The schedule in `config/schedules.yml` runs it every 12 hours. Tokens last 24 hours.
- The UI calls `POST CRIBL_API_URL/endpoints/billing-token` only when the token looks expired, after a credential change ("Test connection"), or after a `401`. A `401` triggers one forced refresh (`{ "force": true }`) and a retry.
- The token endpoint accepts client credentials as HTTP Basic auth, so the backend's token request body holds only `grant_type` and `audience`. The proxy injects the credential from KV.
- The backend writes the token to KV with `encrypted=true` and responds with only `{ ok, refreshed, expiresAt }`. **Neither the secret nor the token reaches the browser.**

In plain `npm run dev` outside Cribl, backends don't run, so the Vite server authenticates `/gateway/<env>` itself from `.env.local`. In Live Preview, the SDK's preview plugins run the backend locally under the Leader's control.

Backend endpoints and external hosts require an Enterprise license or plan.

## Production and staging

**Settings > Cribl.Cloud environment** switches every Billing API call between production (`cribl.cloud`) and staging (`cribl-staging.cloud`). The default is always production, even inside a staging Workspace. Staging is opt-in, and a staging Organization ID detected from the host is pre-filled for when you switch. All hostnames and KV key names come from `shared/cloudEnv.ts`; a test checks that `config/proxies.yml` declares each host and injects that environment's keys.

- Each environment has its own credential, token, and Organization ID. Staging KV keys add a `Staging` suffix (`billingClientBasicStaging`, `billingTokenStaging`, …), so a staging secret is never sent to a production host, or the reverse.
- The UI sends `{ env }` to the `billing-token` endpoint. Scheduled refreshes send no `env`, so they refresh the environment saved in `chargeback/config`.
- The header shows a **Staging** badge while staging is selected.
- The staging OAuth audience is assumed to be `https://api.cribl-staging.cloud`. This hasn't been verified against a staging credential yet.

## Packaging: internal vs. customer builds

| Command | Output | Environments | `proxies.yml` hosts |
|---|---|---|---|
| `npm run package` | `build/finops-chargeback-<v>.tgz` | Production + Staging switch | `login.*` and `gateway.*` for both domains |
| `npm run package:customer` | `build/finops-chargeback-<v>-customer.tgz` | Production only | `login.cribl.cloud`, `gateway.cribl.cloud` |

Typical flow: run `npm run package` (bumps the version), install it in staging and test, then run `npm run package:customer` to build the customer archive at the **same version** from the same code. Pass `--minor`, `--major` or `--version X.Y.Z` to pick a different version.

`scripts/package-customer.mjs`:

- Removes everything between `# >>> staging` and `# <<< staging` in `config/proxies.yml`. It refuses to package if the markers are missing or `cribl-staging` appears anywhere else, so keep staging-only entries inside that block.
- Builds with `VITE_FINOPS_CUSTOMER_BUILD=true`. `STAGING_AVAILABLE` (`src/lib/buildFlavor.ts`) then removes the switch and badge from the bundle, and `normalizeConfig` pins `cloudEnv` to production, even when KV holds a staging selection from an earlier build.
- Restores `config/proxies.yml`, and any regular archive of the same version, afterwards.

The staging hostnames still appear as constants in `shared/cloudEnv.ts`, so they're in the JS bundle. No code path uses them in a customer build, and the platform proxy would block those hosts anyway.

## Billing API findings (verified 2026-12-09)

Full reference: https://docs.cribl.io/cribl-as-code/api-reference/management-plane.md. The example pages omit the Workspace parameters.

- `GET /v1/organizations/{org}/billing/credits/timeseries?window=monthly|daily&startingOn&endingBefore` returns `{ items: [{ date, credits, dimensions: [{ dimension, credits }] }], count }`. By default each `dimension` is a product.
- **`groupBy=workspace`** makes each `dimension` a Workspace ID. The app always sends it. The live API validates it: any other value returns `400 groupBy must be one of the following values: workspace`. An item's `credits` can exceed the sum of its Workspace dimensions, because some credits can't be attributed to a Workspace. `toWorkspaceUsageRecords` books that remainder as Organization-level, so statement totals still match. The API can't group by Workspace and product at once, so live records use the product `All products`.
- `workspaceIds=a&workspaceIds=b` (up to 100) narrows the breakdown and requires `groupBy=workspace`; without it the API returns 400. The app doesn't use it.
- Per the FinOps Center docs, only contract-era months have per-Workspace data. Plan-era months come back with no Workspace dimensions, so they're reported entirely as Organization-level.
- `GET …/billing/credits/stats?includeWorkspaces=true&limit&offset` also returns per-Workspace totals for the current contract: `monthlyAverageCredits`, `thisCalendarMonthCredits`, `trailingCreditsBreakdown`. Settings uses it as a Workspace source. It returns 404 without a contract (verified live).
- **Workspace discovery** in Settings merges four sources: usage for the last two months, `GET …/workspaces`, contract stats, and the Workspace the app runs in (when its Organization matches). With a Billing Reader credential, `GET …/workspaces` returned an empty list for our test Organization. A non-billed Organization can therefore show no Workspaces; Settings explains this, and rules can use typed IDs.
- `stats` and `grants` return 404 when the Organization has no contract.
- `GET /v1/organizations/{org}/workspaces` returns `{ items: [{ workspaceId, region, leaderFQDN, state }], count }`.
- **Not yet seen live:** a non-empty `groupBy=workspace` response. The test Organization has no contract and reports zero credits. The parser follows the documented schema.

## Extending to new chargeback dimensions

1. Add the dimension to `Dimension` and `DIMENSION_LABELS` in `src/lib/chargeback/types.ts`, and add the matching field to `UsageRecord`.
2. Handle it in `dimensionValue()` in `src/lib/chargeback/engine.ts`.
3. Populate the field in the data source, and add a dimension picker to the rule editor.
