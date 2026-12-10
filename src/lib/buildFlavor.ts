/**
 * Build flavour. `npm run package:customer` sets VITE_FINOPS_CUSTOMER_BUILD=true, which removes
 * the staging environment from the UI and config (and scripts/package-customer.mjs drops the
 * staging hosts from proxies.yml). Every other build, including dev, offers both environments.
 */
export const STAGING_AVAILABLE = import.meta.env.VITE_FINOPS_CUSTOMER_BUILD !== 'true';
