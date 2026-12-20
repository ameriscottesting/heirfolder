import { expect, request, type APIRequestContext } from '@playwright/test';
import { createVaultFile, openSlot, readPayload, writePayload, type VaultFile } from '../../src/core/crypto';
import { nodeCrypto } from '../../src/server/node-crypto';
import type { VaultData } from '../../src/shared/types';
import { FAKE_GOOGLE_URL } from './constants';
import type { FakeFile, FakeGoogleSettings, FakeGoogleStats, FakeInvitation } from './fake-google-server';

/** Drives the fake Google from Playwright tests, over its /__google control endpoints. */
export class FakeGoogleControl {
  private constructor(private readonly ctx: APIRequestContext) {}

  /** `baseURL`: which fake Google (the phone tests have their own). */
  static async connect(baseURL = FAKE_GOOGLE_URL): Promise<FakeGoogleControl> {
    return new FakeGoogleControl(await request.newContext({ baseURL }));
  }

  private async ok(res: Promise<import('@playwright/test').APIResponse>) {
    const r = await res;
    expect(r.ok(), await r.text()).toBe(true);
    return r;
  }

  async reset(): Promise<void> {
    await this.ok(this.ctx.post('/__google/reset'));
  }

  /** Every "shared with you" email Drive would have sent, oldest first. */
  async invitations(): Promise<FakeInvitation[]> {
    return (await (await this.ok(this.ctx.get('/__google/invitations'))).json()) as FakeInvitation[];
  }

  async files(): Promise<FakeFile[]> {
    return (await (await this.ok(this.ctx.get('/__google/files'))).json()) as FakeFile[];
  }

  /** The Drive copy of a profile's vault, if there is one. */
  async vaultFile(profileId: string): Promise<FakeFile | undefined> {
    return (await this.files()).find((f) => f.name === `${profileId}.kinfolio.json` && !f.trashed);
  }

  /** Another device (the PC) uploads a vault, as Sync this profile does. */
  async addVault(fileName: string, content: string, profileName: string): Promise<FakeFile> {
    return (await (await this.ok(this.ctx.post('/__google/files', { data: { name: fileName, content, profileName } }))).json()) as FakeFile;
  }

  async editRemote(id: string, content: string): Promise<FakeFile> {
    return (await (await this.ok(this.ctx.put(`/__google/files/${id}`, { data: { content } }))).json()) as FakeFile;
  }

  async trash(id: string): Promise<void> {
    await this.ok(this.ctx.delete(`/__google/files/${id}`));
  }

  /** The next `times` requests whose path contains `match` fail with `status` (0: the connection drops). */
  async fail(status: number, times = 1, match = ''): Promise<void> {
    await this.ok(this.ctx.post('/__google/fail', { data: { status, times, match } }));
  }

  async set(settings: Partial<FakeGoogleSettings>): Promise<void> {
    await this.ok(this.ctx.patch('/__google/settings', { data: settings }));
  }

  async revokeAll(): Promise<void> {
    await this.ok(this.ctx.post('/__google/revoke-all'));
  }

  async stats(): Promise<FakeGoogleStats> {
    return (await (await this.ok(this.ctx.get('/__google/stats'))).json()) as FakeGoogleStats;
  }

  /**
   * Another device (say, the phone) opens the Drive copy with the passphrase, changes it and saves it
   * back: exactly what the Android app will do, with the same code.
   */
  async editOnAnotherDevice(profileId: string, passphrase: string, change: (data: VaultData) => void): Promise<FakeFile> {
    const file = await this.vaultFile(profileId);
    expect(file, `${profileId} has a copy in Drive`).toBeTruthy();
    const vault = JSON.parse(file!.content) as VaultFile;
    const { dataKey } = await openSlot(nodeCrypto, vault, passphrase);
    const data = JSON.parse(await readPayload(nodeCrypto, vault, dataKey)) as VaultData;
    change(data);
    const next = await writePayload(nodeCrypto, vault, dataKey, JSON.stringify(data));
    return this.editRemote(file!.id, JSON.stringify(next, null, 2));
  }

  /** Put a different vault (other passphrases) where the profile's Drive copy is. */
  async replaceWithOtherVault(profileId: string, data: VaultData, passphrases: { owner: string; nextOfKin: string }): Promise<void> {
    const file = await this.vaultFile(profileId);
    const { file: other } = await createVaultFile(nodeCrypto, JSON.stringify(data), passphrases, { name: 'scrypt', N: 1024, r: 8, p: 1 });
    await this.editRemote(file!.id, JSON.stringify(other, null, 2));
  }

  async dispose(): Promise<void> {
    await this.ctx.dispose();
  }
}
