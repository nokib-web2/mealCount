import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { MONGODB_URI, ADMIN_PASSWORD, ...env } = process.env;
if (!/^mongodb(?:\+srv)?:\/\//.test(MONGODB_URI ?? '') || /[<>]/.test(MONGODB_URI) ||
    !ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12) {
  console.error('Set MONGODB_URI and an ADMIN_PASSWORD of at least 12 characters as Cloudflare Build secrets.');
  process.exit(1);
}

const directory = mkdtempSync(join(tmpdir(), 'mealcount-deploy-'));
try {
  const path = join(directory, 'secrets.json');
  writeFileSync(path, JSON.stringify({ MONGODB_URI, ADMIN_PASSWORD }), { mode: 0o600 });
  const result = spawnSync('npx', ['--yes', 'wrangler@4', 'deploy', '--secrets-file', path], {
    env,
    stdio: 'inherit'
  });
  if (result.error || result.signal) console.error('Wrangler could not complete the deployment.');
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(directory, { recursive: true, force: true });
}
