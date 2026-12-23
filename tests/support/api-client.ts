import { expect, type APIRequestContext } from '@playwright/test';
import type { Asset, AssetInput, Contact, ContactInput, DocumentInput, DocumentRecord, GuideStep, GuideStepInput, VaultData } from '../../src/shared/types';

/** Where each kind of imported record is deleted from. */
const RECORD_PATH = { contacts: '/api/contacts', documents: '/api/documents', steps: '/api/guide-steps' } as const;

export interface ImportResult {
  imported: number;
  ids: string[];
  skipped: { row: number; values: Record<string, string>; errors: { column: string; message: string }[] }[];
}

/**
 * A thin typed wrapper over the REST API, used to set up test data quickly
 * instead of clicking through the UI. Every created item is remembered so
 * `cleanup()` can delete it after the test.
 */
export class KinfolioApi {
  private readonly created: { path: string; id: string }[] = [];

  constructor(readonly request: APIRequestContext) {}

  private async create<T extends { id: string }>(path: string, body: unknown): Promise<T> {
    const res = await this.request.post(path, { data: body });
    expect(res.status(), `POST ${path}: ${await res.text()}`).toBe(201);
    const item = (await res.json()) as T;
    this.created.push({ path, id: item.id });
    return item;
  }

  createAsset(input: AssetInput): Promise<Asset> {
    return this.create<Asset>('/api/assets', input);
  }

  createContact(input: ContactInput): Promise<Contact> {
    return this.create<Contact>('/api/contacts', input);
  }

  createDocument(input: DocumentInput): Promise<DocumentRecord> {
    return this.create<DocumentRecord>('/api/documents', input);
  }

  createStep(input: GuideStepInput): Promise<GuideStep> {
    return this.create<GuideStep>('/api/guide-steps', input);
  }

  /** Import a CSV of assets through the API, expect it to succeed, and delete the new items after the test. */
  async importCsv(csv: string): Promise<Asset[]> {
    return this.trackAssets(await this.importIds('assets', csv));
  }

  /** Import contacts, documents or guide steps through the API and delete them after the test. Returns their ids in file order. */
  async importRecords(kind: 'contacts' | 'documents' | 'steps', csv: string): Promise<string[]> {
    const ids = await this.importIds(kind, csv);
    for (const id of ids) this.track(RECORD_PATH[kind], id);
    return ids;
  }

  /**
   * Import only the ready rows of a file (skipInvalid), expect it to succeed, and clean up what was
   * created. Returns the response: what was imported and which rows were skipped.
   */
  async importReady(kind: 'assets' | 'contacts' | 'documents' | 'steps', csv: string): Promise<ImportResult> {
    const res = await this.request.post(`/api/import/${kind}`, { data: { csv, skipInvalid: true } });
    expect(res.status(), `POST /api/import/${kind} (skipInvalid): ${await res.text()}`).toBe(201);
    const body = (await res.json()) as ImportResult;
    if (kind === 'assets') await this.trackAssets(body.ids);
    else for (const id of body.ids) this.track(RECORD_PATH[kind], id);
    return body;
  }

  private async importIds(kind: string, csv: string): Promise<string[]> {
    const res = await this.request.post(`/api/import/${kind}`, { data: { csv } });
    expect(res.status(), `POST /api/import/${kind}: ${await res.text()}`).toBe(201);
    return ((await res.json()) as { ids: string[] }).ids;
  }

  /**
   * Register assets made some other way (e.g. an import through the UI) for cleanup, and return them.
   * Debts are deleted before what they're secured on, whatever order they were created in.
   */
  async trackAssets(ids: string[]): Promise<Asset[]> {
    const { assets } = await this.vault();
    const found = ids.map((id) => assets.find((a) => a.id === id)!);
    const isDebt = (a: Asset) => a.securedAgainstId !== null;
    for (const a of [...found.filter((a) => !isDebt(a)), ...found.filter(isDebt)]) this.track('/api/assets', a.id);
    return found;
  }

  /** Register something created through the UI so it gets cleaned up too. */
  track(path: string, id: string): void {
    this.created.push({ path, id });
  }

  async vault(): Promise<VaultData> {
    const res = await this.request.get('/api/vault');
    expect(res.ok()).toBeTruthy();
    return res.json();
  }

  async findAssetByName(name: string): Promise<Asset | undefined> {
    return (await this.vault()).assets.find((a) => a.name === name);
  }

  /** Delete in reverse order so dependants (e.g. a mortgage) go before what they depend on. */
  async cleanup(): Promise<void> {
    for (const { path, id } of this.created.reverse()) {
      const res = await this.request.delete(`${path}/${id}`);
      expect([204, 404], `cleanup ${path}/${id}`).toContain(res.status());
    }
    this.created.length = 0;
  }
}
