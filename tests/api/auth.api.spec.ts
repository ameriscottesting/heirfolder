import { test, expect } from './api-fixtures';
import { BASE_URL, DEMO_PROFILE, PASSPHRASES } from '../support/constants';
import { request } from '@playwright/test';

test.describe('Signing in and out', () => {
  test('health check needs no session @smoke', async ({ anonymous }) => {
    const res = await anonymous.get('/api/health');
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
  });

  const protectedEndpoints = [
    ['GET', '/api/session'],
    ['GET', '/api/vault'],
    ['GET', '/api/summary'],
    ['GET', '/api/assets'],
    ['GET', '/api/contacts'],
    ['GET', '/api/documents'],
    ['GET', '/api/guide-steps'],
    ['POST', '/api/assets'],
    ['PUT', '/api/rates'],
    ['GET', '/api/import/assets/template'],
    ['POST', '/api/import/assets/preview'],
    ['POST', '/api/import/assets'],
    ['POST', '/api/import/contacts/preview'],
    ['GET', '/api/import/documents/template'],
  ] as const;

  for (const [method, path] of protectedEndpoints) {
    test(`${method} ${path} is refused without a session`, async ({ anonymous }) => {
      const res = await anonymous.fetch(path, { method, data: {} });
      expect(res.status()).toBe(401);
      expect(await res.json()).toEqual({ error: 'Please sign in' });
    });
  }

  test('a wrong passphrase is rejected and sets no cookie', async ({ anonymous }) => {
    const res = await anonymous.post('/api/session', { data: { profileId: DEMO_PROFILE.id, passphrase: 'not-the-right-one' } });
    expect(res.status()).toBe(401);
    expect(res.headers()['set-cookie']).toBeUndefined();
  });

  test('an empty passphrase is a bad request', async ({ anonymous }) => {
    const res = await anonymous.post('/api/session', { data: { profileId: DEMO_PROFILE.id, passphrase: '' } });
    expect(res.status()).toBe(400);
  });

  test('each passphrase opens the vault with its own role', async ({ anonymous }) => {
    for (const [passphrase, role] of [
      [PASSPHRASES.owner, 'owner'],
      [PASSPHRASES.family, 'nextOfKin'],
    ] as const) {
      const res = await anonymous.post('/api/session', { data: { profileId: DEMO_PROFILE.id, passphrase } });
      expect(res.status()).toBe(200);
      expect(await res.json()).toMatchObject({ role, ownerName: 'Alex Morgan' });
    }
  });

  test('the session cookie is HttpOnly and SameSite=Strict', async ({ anonymous }) => {
    const res = await anonymous.post('/api/session', { data: { profileId: DEMO_PROFILE.id, passphrase: PASSPHRASES.family } });
    const cookie = res.headers()['set-cookie'];
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
  });

  test('signing out ends that session only', async () => {
    // Use two fresh sessions so the shared test sessions are never signed out.
    const a = await request.newContext({ baseURL: BASE_URL });
    const b = await request.newContext({ baseURL: BASE_URL });
    await a.post('/api/session', { data: { profileId: DEMO_PROFILE.id, passphrase: PASSPHRASES.family } });
    await b.post('/api/session', { data: { profileId: DEMO_PROFILE.id, passphrase: PASSPHRASES.family } });

    expect((await a.delete('/api/session')).status()).toBe(204);
    expect((await a.get('/api/vault')).status()).toBe(401);
    expect((await b.get('/api/vault')).status()).toBe(200);

    await b.delete('/api/session');
    await Promise.all([a.dispose(), b.dispose()]);
  });

  test('a forged session cookie is refused', async () => {
    const ctx = await request.newContext({
      baseURL: BASE_URL,
      extraHTTPHeaders: { Cookie: 'kinfolio_session=forged-token-value' },
    });
    expect((await ctx.get('/api/vault')).status()).toBe(401);
    await ctx.dispose();
  });
});

test.describe('Security headers', () => {
  test('pages are served with a strict content security policy', async ({ anonymous }) => {
    const res = await anonymous.get('/');
    const headers = res.headers();
    expect(headers['content-security-policy']).toContain("script-src 'self'");
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['x-content-type-options']).toBe('nosniff');
  });

  test('API responses are never cached', async ({ owner }) => {
    const res = await owner.get('/api/vault');
    expect(res.headers()['cache-control']).toBe('no-store');
  });

  test('path traversal cannot read files outside the public folder', async ({ anonymous }) => {
    for (const path of ['/../package.json', '/%2e%2e/package.json', '/js/../../src/server/app.ts']) {
      const res = await anonymous.get(path);
      expect(await res.text(), path).not.toContain('"devDependencies"');
      expect(await res.text(), path).not.toContain('createServer');
    }
  });
});
