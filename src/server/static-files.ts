import { readFile } from 'node:fs/promises';
import { join, posix, resolve, sep } from 'node:path';

/**
 * Where the web page's files (index.html, styles.css, the compiled scripts) come from:
 * the public/ folder when running from source, or inside the .exe when HeirFolder is
 * packaged as a single file (see scripts/build-exe.ts).
 */
export interface StaticFiles {
  /** The file's bytes, or null if there is no such file. `path` is relative, with forward slashes. */
  read(path: string): Promise<Buffer | null>;
}

/**
 * Turn a URL path into a safe relative file path ("/js/client/main.js" -> "js/client/main.js"),
 * or null if it tries to climb out of the folder. "/" is the app shell.
 */
export function staticPath(urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const relative = posix.normalize(decoded.replace(/\\/g, '/')).replace(/^\/+/, '');
  if (relative === '' || relative === '.') return 'index.html';
  if (relative === '..' || relative.startsWith('../')) return null;
  return relative;
}

export function diskFiles(dir: string): StaticFiles {
  const root = resolve(dir);
  return {
    async read(path) {
      const full = resolve(join(root, path));
      if (full !== root && !full.startsWith(root + sep)) return null;
      try {
        return await readFile(full);
      } catch {
        return null;
      }
    },
  };
}

/** Files embedded in a single executable. `getAsset` is node:sea's, injected so it can be tested anywhere. */
export function embeddedFiles(getAsset: (key: string) => ArrayBuffer): StaticFiles {
  return {
    async read(path) {
      try {
        return Buffer.from(getAsset(path));
      } catch {
        return null; // node:sea throws for a key that isn't embedded
      }
    },
  };
}
