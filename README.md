# FinOps Chargeback

Turn your Cribl.Cloud credit consumption into chargeback statements for the teams that use it.

FinOps Chargeback reads your Organization's consumption from the Cribl.Cloud Billing API (the same data behind the FinOps Center). It allocates each Workspace's usage to your internal cost centers and produces a monthly statement you can export.

## Features

- **Cost centers:** define the teams, business units, or GL codes you charge back to.
- **Workspace allocation:** charge a Workspace entirely to one cost center, or split it by percentage (for example, 60% Engineering and 40% Security). A catch-all rule covers any Workspace without its own rule.
- **Unallocated usage, your way:** report it separately, charge it to a shared cost center, or spread it across cost centers in proportion to their usage.
- **Monthly statements:** totals by cost center, drill-down by Workspace, and CSV export with cost-center codes.
- **Your contract rate:** enter your effective price per credit so statements match your invoice.
- **Audit trail:** settings record who last changed them and when.

## Requirements

- Cribl.Cloud (commercial). The Billing API isn't available on-prem or in Cribl.Cloud Government.
- A Cribl.Cloud plan that allows Apps to run backend functions and call external hosts (Enterprise).
- A Cribl.Cloud **API Credential** with the **Billing Reader** role.

## Setup

1. Install the app. Then, in **App Settings > External API Access**, approve `login.cribl.cloud` and `gateway.cribl.cloud`.
2. Open the app and go to **Settings**.
3. Choose **Cribl.Cloud Billing API**. Confirm the Organization ID; it's detected automatically from your Workspace address.
4. Enter the API Credential's Client ID and Client Secret, then select **Test connection**.
5. Add your cost centers and assign each Workspace to one or more of them.
6. Open **Chargeback report** and pick a billing period.

The API Credential is stored encrypted in the app's key-value store. It can't be read back, and it is used only by the platform proxy. Access tokens are refreshed server-side every 12 hours by the app's backend, so neither the credential nor the tokens ever reach the browser. Administrators can also pre-seed the credential as an encrypted `billingClientBasic` entry (base64 of `clientId:clientSecret`) under **App Settings > Key-Value Stores**.

## Good to know

- Billing data is aggregated daily and monthly. Statements are monthly, and the current month is still accruing.
- Organizations without a contract (for example, free tier) report zero consumption.
- Per-Workspace consumption is available for contract-era months. Credits the Billing API can't attribute to a Workspace, and all usage from plan-era months, appear as **Organization-level**. Assign that usage with a rule or with the unallocated-usage setting.
- Without a Billing API connection, you can explore the app with built-in **demo data**.
