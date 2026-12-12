import { test as base, request, type APIRequestContext } from '@playwright/test';
import { KinfolioApi } from '../support/api-client';
import { BASE_URL, STORAGE_STATE } from '../support/constants';

interface ApiFixtures {
  owner: APIRequestContext;
  family: APIRequestContext;
  anonymous: APIRequestContext;
  /** Creates test data as the owner and deletes it again after the test. */
  seed: KinfolioApi;
}

export const test = base.extend<ApiFixtures>({
  owner: async ({}, use) => {
    const ctx = await request.newContext({ baseURL: BASE_URL, storageState: STORAGE_STATE.owner });
    await use(ctx);
    await ctx.dispose();
  },
  family: async ({}, use) => {
    const ctx = await request.newContext({ baseURL: BASE_URL, storageState: STORAGE_STATE.family });
    await use(ctx);
    await ctx.dispose();
  },
  anonymous: async ({}, use) => {
    const ctx = await request.newContext({ baseURL: BASE_URL });
    await use(ctx);
    await ctx.dispose();
  },
  seed: async ({ owner }, use) => {
    const api = new KinfolioApi(owner);
    await use(api);
    await api.cleanup();
  },
});

export { expect } from '@playwright/test';
