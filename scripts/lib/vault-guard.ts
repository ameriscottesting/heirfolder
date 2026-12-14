/**
 * Decides whether a file in Git could be someone's vault or profile list, or a Google sign-in secret.
 *
 * Only the demo data may ever reach the repository, and it's generated from source code
 * (src/core/demo-data.ts), never committed as a vault. So any vault-shaped file is a mistake,
 * whatever it's called or wherever it is.
 */

export interface VaultFinding {
  path: string;
  reason: string;
}

/** The install's data folder (top level only: tests/data/ is test code) and generated test folders. */
const ROOT_DATA_FOLDER = 'data/';
const GENERATED_FOLDERS = ['.tmp/', '.auth/'];

/** A vault's JSON header, as written by src/server/crypto.ts. */
const VAULT_CONTENT = /"format"\s*:\s*"kinfolio-vault"/;
/** A profile list, as written by src/server/profiles.ts. */
/** Google's OAuth client download, or a saved sign-in. */
const GOOGLE_SECRET_CONTENT = /"(client_secret|refresh_token)"\s*:\s*"[^"]{8,}"/;
const REGISTRY_CONTENT = /"profiles"\s*:\s*\[\s*\{[^\]]*"file"\s*:\s*"[^"]*\.kinfolio\.json"/;

export function checkPath(path: string): string | null {
  const p = path.replace(/\\/g, '/');
  const base = p.split('/').pop() ?? p;
  if (/\.kinfolio\.json(\.tmp)?$/i.test(base)) return 'vault file name';
  if (/^profiles\.json(\.tmp)?$/i.test(base)) return 'profile list file name';
  if (/^(google-(client|token)|sync)\.json(\.tmp)?$/i.test(base)) return 'Google Drive sign-in or sync file name';
  if (/^client_secret.*\.json$/i.test(base)) return "Google client file (as Google names the download)";
  if (p.startsWith(ROOT_DATA_FOLDER)) return `inside the ${ROOT_DATA_FOLDER} folder`;
  const folder = GENERATED_FOLDERS.find((f) => p.startsWith(f) || p.includes(`/${f}`));
  if (folder) return `inside ${folder}`;
  return null;
}

export function checkContent(text: string): string | null {
  if (VAULT_CONTENT.test(text)) return 'contains an encrypted vault';
  if (REGISTRY_CONTENT.test(text)) return 'contains a profile list';
  if (GOOGLE_SECRET_CONTENT.test(text)) return 'contains a Google client secret or sign-in token';
  return null;
}

/** Check every tracked file. `read` returns a file's text, or null to skip it (binary, too big, deleted). */
export function findVaultFiles(paths: string[], read: (path: string) => string | null): VaultFinding[] {
  const findings: VaultFinding[] = [];
  for (const path of paths) {
    const byName = checkPath(path);
    if (byName) {
      findings.push({ path, reason: byName });
      continue;
    }
    const text = read(path);
    const byContent = text === null ? null : checkContent(text);
    if (byContent) findings.push({ path, reason: byContent });
  }
  return findings;
}
