import { defineConfig, loadEnv, type IndexHtmlTransformContext, type IndexHtmlTransformResult, type ViteDevServer } from 'vite'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'path'
import react from '@vitejs/plugin-react'
import { backendPreviewPlugin, backendWatchPlugin } from '@cribl/apps/preview'
import { servePackageTgz } from '@cribl/apps/package'

const packageEndpointPlugin = () => ({
  name: 'vite-plugin-package-endpoint',
  configureServer(server: ViteDevServer) {
    server.middlewares.use('/package.tgz', (req: IncomingMessage, res: ServerResponse) => {
      void servePackageTgz(req, res, server.config.root)
    })
  },
})

const injectScriptFromQueryPlugin = () => {
  let initScriptUrl: string | null = null;
  return {
    name: 'inject-script-from-query',
    // Dev-only: without this, the `__dev__` app ID is baked into production builds.
    apply: 'serve' as const,
    configureServer(server: ViteDevServer) {
      const root = server.config.root;
      server.watcher.add([
        join(root, 'package.json'),
        join(root, 'config', 'proxies.yml'),
      ]);
      server.watcher.on('change', (file) => {
        if (file === join(root, 'package.json') || file === join(root, 'config', 'proxies.yml')) {
          server.ws.send({ type: 'full-reload' });
        }
      });
    },
    transformIndexHtml(html: string, ctx: IndexHtmlTransformContext): IndexHtmlTransformResult{
      const url = new URL(ctx.originalUrl ?? '/', 'https://localhost');
      initScriptUrl = initScriptUrl || url.searchParams.get('init');
      const root = process.cwd();
      let appName;
      try {
        const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8')) as { name?: string };
        appName = pkg.name;
      } catch {
        /* ignore missing or invalid package.json */
      }
      appName = appName || 'unknown';
      const tags: Array<{ tag: string; attrs?: Record<string, string>; children?: string; injectTo: 'head-prepend' }> = [];
      tags.push({
        tag: 'script',
        children: `window.CRIBL_APP_ID = '__dev__${appName}';`,
        injectTo: 'head-prepend' as const,
      });
      if (initScriptUrl) {
        tags.push({
          tag: 'script',
          attrs: { src: initScriptUrl, type: 'text/javascript' },
          injectTo: 'head-prepend' as const,
        });
      }
      return { html, tags };
    },
  };
};

/**
 * Dev-only stand-in for the Cribl app proxy in front of the Cribl.Cloud Billing API.
 * The browser calls `/gateway/v1/...`; we fetch an OAuth token server-side with
 * CRIBL_CLIENT_ID / CRIBL_CLIENT_SECRET (from .env.local) and forward to gateway.cribl.cloud.
 * Secrets never reach the browser, mirroring `headers.inject` in config/proxies.yml.
 */
const gatewayAuthPlugin = (env: Record<string, string>) => {
  let cached: { token: string; expiresAt: number } | undefined;
  const getToken = async (): Promise<string | undefined> => {
    if (env.CRIBL_BILLING_TOKEN) return env.CRIBL_BILLING_TOKEN;
    if (!env.CRIBL_CLIENT_ID || !env.CRIBL_CLIENT_SECRET) return undefined;
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
    const res = await fetch('https://login.cribl.cloud/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: env.CRIBL_CLIENT_ID,
        client_secret: env.CRIBL_CLIENT_SECRET,
        audience: 'https://api.cribl.cloud',
      }),
    });
    if (!res.ok) throw new Error(`Cribl token request failed: ${res.status}`);
    const body = (await res.json()) as { access_token: string; expires_in: number };
    cached = { token: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
    return cached.token;
  };
  return {
    name: 'dev-gateway-auth',
    apply: 'serve' as const,
    configureServer(server: ViteDevServer) {
      // Runs before Vite's proxy middleware, so the header is forwarded upstream.
      server.middlewares.use('/gateway', (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        getToken().then((token) => {
          if (token) req.headers.authorization = `Bearer ${token}`;
          next();
        }, (err: unknown) => {
          res.statusCode = 502;
          res.end(err instanceof Error ? err.message : String(err));
        });
      });
    },
  };
};

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'CRIBL_');
  return {
  plugins: [react(), packageEndpointPlugin(), injectScriptFromQueryPlugin(), gatewayAuthPlugin(env), backendWatchPlugin(), backendPreviewPlugin()],
  base: './',
  server: {
    cors: true,
    proxy: {
      '/gateway': {
        target: 'https://gateway.cribl.cloud',
        changeOrigin: true,
        secure: true,
        rewrite: (path: string) => path.replace(/^\/gateway/, ''),
      },
    },
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
  },
  };
})

