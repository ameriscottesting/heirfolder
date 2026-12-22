import { expect, request } from '@playwright/test';
import { buildProfile } from '../data/factories';
import { BASE_URL, NO_SESSION } from './constants';

export interface TempProfile {
  id: string;
  name: string;
  ownerPassphrase: string;
  familyPassphrase: string;
}

/**
 * Creates profiles for one test and deletes them (vault and all) afterwards, like the
 * self-cleaning `ownerApi` does for assets. Each delete signs in on its own request context,
 * so it never disturbs the browser or API session the test was using.
 */
export class TempProfiles {
  private readonly created: TempProfile[] = [];

  /** `baseURL`: which HeirFolder server (the sync tests have their own). */
  constructor(private readonly baseURL = BASE_URL) {}

  async create(input = buildProfile()): Promise<TempProfile> {
    const api = await request.newContext({ baseURL: this.baseURL, storageState: NO_SESSION });
    const res = await api.post('/api/profiles', { data: input });
    expect(res.status(), await res.text()).toBe(201);
    const profile = { ...input, ...((await res.json()) as { id: string; name: string }) };
    await api.dispose();
    this.created.push(profile);
    return profile;
  }

  /** Track a profile made some other way (e.g. through the "Add a profile" form). */
  track(profile: TempProfile): void {
    this.created.push(profile);
  }

  async cleanup(): Promise<void> {
    for (const profile of this.created.splice(0)) {
      const api = await request.newContext({ baseURL: this.baseURL, storageState: NO_SESSION });
      const session = await api.post('/api/session', { data: { profileId: profile.id, passphrase: profile.ownerPassphrase } });
      // 404: the test already deleted it.
      if (session.status() !== 404) {
        expect(session.status(), `cleanup sign-in to ${profile.id}`).toBe(200);
        // Confirm with the current name, in case the test renamed it.
        const { name } = ((await session.json()) as { profile: { name: string } }).profile;
        const res = await api.delete(`/api/profiles/${profile.id}`, {
          data: { ownerPassphrase: profile.ownerPassphrase, confirmName: name },
        });
        expect(res.status(), `cleanup delete of ${profile.id}: ${await res.text()}`).toBe(204);
      }
      await api.dispose();
    }
  }
}
