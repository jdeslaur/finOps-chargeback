import { beforeEach, describe, expect, it, vi } from 'vitest';
import { activeOrganizationId, normalizeConfig } from './config';

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal('window', {});
});

describe('normalizeConfig', () => {
  it('migrates a pre-staging config: legacy organizationId becomes the production org', () => {
    const config = normalizeConfig({ version: 1, dataSource: 'billingApi', organizationId: 'happy-otter' } as never);
    expect(config.cloudEnv).toBe('production');
    expect(config.organizationIds).toEqual({ production: 'happy-otter', staging: '' });
    expect('organizationId' in config).toBe(false);
    expect(activeOrganizationId(config)).toBe('happy-otter');
  });

  it('keeps separate org IDs per environment and follows the selected one', () => {
    const config = normalizeConfig({ cloudEnv: 'staging', organizationIds: { production: 'prod-org', staging: 'stg-org' } });
    expect(activeOrganizationId(config)).toBe('stg-org');
    expect(activeOrganizationId({ ...config, cloudEnv: 'production' })).toBe('prod-org');
  });

  it('falls back to production for an unknown environment value', () => {
    expect(normalizeConfig({ cloudEnv: 'qa' as never }).cloudEnv).toBe('production');
  });

  it('defaults to the environment of the Cribl.Cloud host the app runs on', () => {
    vi.stubGlobal('window', { CRIBL_API_URL: 'https://default-brave-fox.cribl-staging.cloud/api/v1' });
    const config = normalizeConfig(undefined);
    expect(config.cloudEnv).toBe('staging');
    expect(config.organizationIds.staging).toBe('brave-fox');
  });
});

describe('customer build', () => {
  it('ignores a saved staging selection and never defaults to staging', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_FINOPS_CUSTOMER_BUILD', 'true');
    vi.stubGlobal('window', { CRIBL_API_URL: 'https://default-brave-fox.cribl-staging.cloud/api/v1' });
    const { normalizeConfig: customerNormalize } = await import('./config');
    expect(customerNormalize({ cloudEnv: 'staging', organizationIds: { production: 'p', staging: 's' } }).cloudEnv).toBe('production');
    expect(customerNormalize(undefined).cloudEnv).toBe('production');
    vi.unstubAllEnvs();
    vi.resetModules();
  });
});
