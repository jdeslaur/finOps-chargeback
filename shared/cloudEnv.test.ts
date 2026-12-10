import { describe, expect, it } from 'vitest';
import proxiesYml from '../config/proxies.yml?raw';
import { billingKvKeys, CLOUD_ENVS, type CloudEnv, cloudEnvForHost } from './cloudEnv';

/** Top-level host keys and their injected Authorization expressions in config/proxies.yml. */
function proxyHosts(): Map<string, string> {
  const hosts = new Map<string, string>();
  let current: string | undefined;
  for (const line of proxiesYml.split('\n')) {
    const host = /^([a-z0-9.-]+):\s*$/.exec(line);
    if (host) current = host[1];
    const auth = /^\s+Authorization:\s*(.+)$/.exec(line);
    if (auth && current) hosts.set(current, auth[1]);
  }
  return hosts;
}

describe('cloud environments', () => {
  it('every environment has matching proxies.yml entries injecting its own KV keys', () => {
    const hosts = proxyHosts();
    for (const env of Object.keys(CLOUD_ENVS) as CloudEnv[]) {
      const { domain } = CLOUD_ENVS[env];
      const keys = billingKvKeys(env);
      expect(hosts.get(`login.${domain}`)).toBe(`"'Basic ' + kv.${keys.clientBasic}"`);
      expect(hosts.get(`gateway.${domain}`)).toBe(`"'Bearer ' + kv.${keys.token}"`);
    }
  });

  it('maps hostnames to environments without confusing the two domains', () => {
    expect(cloudEnvForHost('main-org.cribl.cloud')).toBe('production');
    expect(cloudEnvForHost('main-org.cribl-staging.cloud')).toBe('staging');
    expect(cloudEnvForHost('cribl.cloud.evil.example')).toBeUndefined();
    expect(cloudEnvForHost('localhost')).toBeUndefined();
  });
});
