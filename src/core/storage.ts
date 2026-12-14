/**
 * Where the profile list and the encrypted vault files are kept.
 *
 * Names are plain file names (no folders), already checked by the caller. On the desktop this is
 * the data folder on disk (src/server/node-storage.ts); on a phone it will be the app's private
 * storage. Nothing passed through here is ever decrypted data: only the profile list (names) and
 * encrypted vault files.
 */
export interface Storage {
  /** The file's text, or null if there is no such file. */
  read(name: string): Promise<string | null>;
  /** Replace the file's contents in one step, so a crash never leaves it half-written. */
  write(name: string, text: string): Promise<void>;
  /** Delete the file, and any temporary file left by an interrupted write. Missing files are fine. */
  remove(name: string): Promise<void>;
  exists(name: string): Promise<boolean>;
}

/** Keeps files in memory. For tests, and for trying the app without saving anything. */
export class MemoryStorage implements Storage {
  readonly files = new Map<string, string>();

  async read(name: string): Promise<string | null> {
    return this.files.get(name) ?? null;
  }

  async write(name: string, text: string): Promise<void> {
    this.files.set(name, text);
  }

  async remove(name: string): Promise<void> {
    this.files.delete(name);
  }

  async exists(name: string): Promise<boolean> {
    return this.files.has(name);
  }
}
