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

To use live billing data in `npm run dev`, copy `.env.example` to `.env.local` and set `CRIBL_CLIENT_ID` and `CRIBL_CLIENT_SECRET` (a Billing Reader credential). The Vite server proxies `/gateway` to `gateway.cribl.cloud` and adds a token server-side. Without platform globals, settings fall back to `localStorage`. That fallback is dev-only, because the app iframe has no browser storage.

## Layout

```
src/lib/chargeback/   types, allocation engine, config (KV), CSV export
src/lib/billing/      Billing API client, KV-driven auth, demo data
src/lib/kv.ts         KV store client (encrypted writes for secrets)
backend/              billing-token endpoint (server-side token refresh) + tests
src/pages/            Report and Settings screens
src/components/       Confirmation dialog for volatile actions
src/host-theme.ts     Follows the Cribl shell's light/dark theme
config/proxies.yml    login.cribl.cloud + gateway.cribl.cloud, credentials injected from KV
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

In plain `npm run dev` outside Cribl, backends don't run, so the Vite server authenticates `/gateway` itself from `.env.local`. In Live Preview, the SDK's preview plugins run the backend locally under the Leader's control.

Backend endpoints and external hosts require an Enterprise license or plan.

## Billing API findings (verified 2026-12-08)

- `GET /v1/organizations/{org}/billing/credits/timeseries?window=monthly|daily&startingOn&endingBefore` returns `{ items: [{ date, credits, dimensions: [{ dimension, credits }] }], count }`. Unknown parameters such as `groupBy` are silently ignored.
- `stats` and `grants` return 404 when the Organization has no contract.
- `GET /v1/organizations/{org}/workspaces` returns `{ items: [{ workspaceId, region, leaderFQDN, state }], count }`.
- **Open:** whether `timeseries` dimensions carry a Workspace field. The parser accepts `workspaceId`, `workspace`, or `workspaceName`; anything else is reported as Organization-level.

## Extending to new chargeback dimensions

1. Add the dimension to `Dimension` and `DIMENSION_LABELS` in `src/lib/chargeback/types.ts`, and add the matching field to `UsageRecord`.
2. Handle it in `dimensionValue()` in `src/lib/chargeback/engine.ts`.
3. Populate the field in the data source, and add a dimension picker to the rule editor.
