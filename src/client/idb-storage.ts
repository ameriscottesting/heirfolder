import type { Storage } from '../core/storage.js';

/**
 * Keeps HeirFolder's files in the browser's IndexedDB, for running with no server. On Android this
 * lives in the app's private storage. Only the profile list (names) and encrypted vault files are
 * ever stored here, never decrypted data.
 */
export class IndexedDbStorage implements Storage {
  private db: Promise<IDBDatabase> | null = null;

  constructor(private readonly dbName = 'kinfolio') {}

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('files');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return this.db;
  }

  private async run<T>(mode: IDBTransactionMode, work: (files: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('files', mode);
      const request = work(tx.objectStore('files'));
      // Resolve once the transaction has committed, so a write is on disk before we carry on.
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  async read(name: string): Promise<string | null> {
    const value = await this.run('readonly', (files) => files.get(name));
    return typeof value === 'string' ? value : null;
  }

  async write(name: string, text: string): Promise<void> {
    // One put in one transaction: it lands whole or not at all.
    await this.run('readwrite', (files) => files.put(text, name));
  }

  async remove(name: string): Promise<void> {
    await this.run('readwrite', (files) => files.delete(name));
  }

  async exists(name: string): Promise<boolean> {
    return (await this.run('readonly', (files) => files.count(name))) > 0;
  }
}
