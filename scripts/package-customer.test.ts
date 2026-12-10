import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without type declarations
import { stripStaging } from './package-customer.mjs';

const proxies = readFileSync(new URL('../config/proxies.yml', import.meta.url), 'utf8');

describe('customer package', () => {
  it('removes every staging host and keeps the production ones', () => {
    const out: string = stripStaging(proxies);
    expect(out).not.toContain('cribl-staging');
    expect(out).not.toContain('kv.billingClientBasicStaging');
    expect(out).toMatch(/^login\.cribl\.cloud:/m);
    expect(out).toMatch(/^gateway\.cribl\.cloud:/m);
    expect(out).toContain("'Bearer ' + kv.billingToken\"");
  });

  it('refuses to package if the staging markers go missing', () => {
    expect(() => stripStaging(proxies.replace('# >>> staging', '# staging'))).toThrow(/block/);
  });
});
