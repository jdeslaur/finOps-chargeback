#!/usr/bin/env node
/**
 * Customer package: same app, production only.
 *
 *   npm run package:customer                 # keeps the current version (matches the build you tested)
 *   npm run package:customer -- --minor      # or any `apps package` version flag
 *
 * 1. Removes the `# >>> staging` … `# <<< staging` block from config/proxies.yml, so admins
 *    only see (and approve) the production hosts at install time.
 * 2. Builds with VITE_FINOPS_CUSTOMER_BUILD=true, which removes the staging option from the UI.
 * 3. Runs `apps package`, then renames the archive to build/<name>-<version>-customer.tgz.
 *
 * config/proxies.yml, and any regular build/<name>-<version>.tgz, are always restored afterwards.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const proxiesPath = join(root, 'config', 'proxies.yml');
const pkgPath = join(root, 'package.json');

export function stripStaging(yml) {
  const out = yml.replace(/^# >>> staging[^\n]*\n[\s\S]*?^# <<< staging[^\n]*\n?/m, '');
  if (out === yml) throw new Error('No "# >>> staging" … "# <<< staging" block found in config/proxies.yml.');
  if (/cribl-staging/.test(out)) throw new Error('config/proxies.yml still mentions cribl-staging outside the staging block.');
  for (const host of ['login.cribl.cloud:', 'gateway.cribl.cloud:']) {
    if (!out.includes(`\n${host}`)) throw new Error(`Production host ${host} missing after stripping staging.`);
  }
  return out;
}

function main() {
  const args = process.argv.slice(2);
  const versionArgs = args.some((a) => ['--minor', '--major', '--version'].includes(a.split('=')[0]))
    ? args
    : ['--version', JSON.parse(readFileSync(pkgPath, 'utf8')).version, ...args];

  const originalProxies = readFileSync(proxiesPath, 'utf8');
  const customerProxies = stripStaging(originalProxies);

  // `apps package` writes build/<name>-<version>.tgz; don't clobber a regular package of the same version.
  const { name } = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const stash = [];
  const stashIfPresent = (version) => {
    const path = join(root, 'build', `${name}-${version}.tgz`);
    if (existsSync(path) && !stash.some((s) => s.path === path)) {
      renameSync(path, `${path}.stash`);
      stash.push({ path });
    }
  };
  const vIdx = versionArgs.indexOf('--version');
  if (vIdx >= 0) stashIfPresent(versionArgs[vIdx + 1]);

  let status = 1;
  try {
    writeFileSync(proxiesPath, customerProxies);
    const res = spawnSync('npx', ['apps', 'package', ...versionArgs], {
      stdio: 'inherit',
      env: { ...process.env, VITE_FINOPS_CUSTOMER_BUILD: 'true' },
      shell: process.platform === 'win32',
    });
    status = res.status ?? 1;
    if (status === 0) {
      const { version } = JSON.parse(readFileSync(pkgPath, 'utf8'));
      const built = join(root, 'build', `${name}-${version}.tgz`);
      const customer = join(root, 'build', `${name}-${version}-customer.tgz`);
      renameSync(built, customer);
      console.log(`Customer package: ${customer}`);
    }
  } finally {
    writeFileSync(proxiesPath, originalProxies);
    for (const { path } of stash) renameSync(`${path}.stash`, path);
  }
  process.exit(status);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
