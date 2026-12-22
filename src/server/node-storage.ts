import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type { Storage } from '../core/storage.js';

/**
 * Keeps HeirFolder's files in one folder on disk: the profile list and one encrypted vault per
 * profile. Files are written owner-only (mode 600) and replaced atomically via a temporary file.
 */
export class FolderStorage implements Storage {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = resolve(dir);
  }

  /** Callers pass plain file names; refuse anything that could reach outside the folder. */
  private path(name: string): string {
    if (name !== basename(name) || name === '' || name === '.' || name === '..') {
      throw new Error(`Not a plain file name: ${name}`);
    }
    return join(this.dir, name);
  }

  async read(name: string): Promise<string | null> {
    try {
      return await readFile(this.path(name), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async write(name: string, text: string): Promise<void> {
    const path = this.path(name);
    await mkdir(this.dir, { recursive: true });
    const tmp = `${path}.tmp`;
    await writeFile(tmp, text, { mode: 0o600 });
    await rename(tmp, path);
  }

  async remove(name: string): Promise<void> {
    const path = this.path(name);
    await rm(path, { force: true });
    await rm(`${path}.tmp`, { force: true });
  }

  async exists(name: string): Promise<boolean> {
    return existsSync(this.path(name));
  }
}
