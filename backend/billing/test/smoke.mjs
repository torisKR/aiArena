import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
await build({ entryPoints: ['src/index.ts'], bundle: true, format: 'esm', platform: 'browser', outfile: 'dist/worker.js' });
const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, scriptPath: 'dist/worker.js', compatibilityDate: '2026-09-21', compatibilityFlags: ['nodejs_compat'], bindings: { BILLING_ENABLED: 'false' } }));
try {
  const response = await mf.dispatchFetch('https://billing.test/v1/entitlement');
  const data = await response.json();
  if (response.status !== 503 || data.error !== 'billing_disabled') throw new Error('smoke_failed');
  console.log('Bundled Worker in workerd: HTTP 503 billing_disabled (expected).');
} finally { await mf.dispose(); }
