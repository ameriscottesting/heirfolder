/**
 * Fails if any vault or profile list is tracked by Git. Runs in CI and before you push.
 * Usage: npm run check:vaults
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { findVaultFiles } from './lib/vault-guard.js';

const MAX_BYTES = 5_000_000;
const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);

const findings = findVaultFiles(tracked, (path) => {
  if (!existsSync(path) || statSync(path).size > MAX_BYTES) return null;
  const buffer = readFileSync(path);
  return buffer.includes(0) ? null : buffer.toString('utf8'); // skip binaries such as screenshots
});

if (findings.length) {
  for (const f of findings) {
    const message = `${f.path}: ${f.reason}. Only demo data may be committed. Remove it from Git and, if it was a real vault, change its passphrases.`;
    console.error(process.env.GITHUB_ACTIONS ? `::error file=${f.path}::${message}` : message);
  }
  process.exit(1);
}
console.log(`No vault or profile files among ${tracked.length} tracked files.`);
