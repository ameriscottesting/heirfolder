import type { VaultFile } from '../../src/core/crypto';

/**
 * Fixed vault files, made once with each crypto engine (scripted, then pasted here) and never
 * regenerated. If a change to the vault code stops these from opening, it has broken every
 * existing vault, on the PC and on the phone.
 *
 * Written as TypeScript rather than .json so the no-vault check (scripts/lib/vault-guard.ts)
 * doesn't mistake them for a real vault. They hold only the made-up text below.
 */

export const GOLDEN_PASSPHRASES = { owner: 'golden-owner-passphrase', nextOfKin: 'golden-family-passphrase' };

export const GOLDEN_PLAINTEXT = '{"note":"Golden vault: Medellín, £, €, 日本","amountMinor":65000000000}';

/** Made by Node's crypto (the desktop app), with the fast test key-derivation setting. */
export const GOLDEN_NODE_VAULT: VaultFile = {
  format: 'kinfolio-vault',
  version: 1,
  kdf: {
    name: 'scrypt',
    N: 1024,
    r: 8,
    p: 1,
  },
  keySlots: [
    {
      role: 'owner',
      salt: 'oQV4LiMWNU8L1eVSvJXHxQ==',
      iv: 'Eq03VROUfotJtL0V',
      tag: 'EIJXXFZ3LalDHyWJS4Ap7Q==',
      ciphertext: 'Vv4W70ZwRMU1WYK3nhNSsM9SZg+b7PZmYXFmtVJ14+U=',
    },
    {
      role: 'nextOfKin',
      salt: '8kFSFrZbGU2nyx4FeRGyuQ==',
      iv: 'FTMazWs/JVVrrrVl',
      tag: 'w62d03WMhneIzIqm28jZeA==',
      ciphertext: 'M7eXsl3Y2owuDrVKJn4b7BnLkRsBrUAfazHVfrch+ZQ=',
    },
  ],
  payload: {
    iv: 'Zy51ToFR+gLQq9R3',
    tag: 'oHDYQMl/9Cd3AIq4kX8g6g==',
    ciphertext: 'KwY3dlHoFF/fWOUjXm/GzR5CfAakbnw6vPkeGvKd0CLicj94PDmESqLURpUH+tjyde4nEKuTSJ3pvflBlJ4wkk9otyV5cAK96IIlE+0=',
  },
};

/** Made by Web Crypto + @noble/hashes (the phone and browser engine), same settings. */
export const GOLDEN_WEB_VAULT: VaultFile = {
  format: 'kinfolio-vault',
  version: 1,
  kdf: {
    name: 'scrypt',
    N: 1024,
    r: 8,
    p: 1,
  },
  keySlots: [
    {
      role: 'owner',
      salt: 'iQJqK7ontDHGUO2eUzChxw==',
      iv: 'fMjYxT+H4qDe8VZM',
      tag: '3uuFVJx0qwPNDOeRtPMRDA==',
      ciphertext: 'hwlTi1JWBplTOKXj2PFA1aVq9c0xM2UglF417F6+80E=',
    },
    {
      role: 'nextOfKin',
      salt: '1rWJhgxvMt9Sd0EHU8sLJg==',
      iv: '1JcaX5OQ4NdEEYbD',
      tag: 'k4Us3v2TQ5mCTW87nlC+nw==',
      ciphertext: 'YD5D53ZVHv0leogr/A8Xh+3C+Euv/jUphHfVUS9V43o=',
    },
  ],
  payload: {
    iv: '0whja6fBxzNYzbgW',
    tag: 'atC/jNwIOYcxeqOqeu+EQA==',
    ciphertext: 'GBlK8s/fJ1gwwRW5YuvGlIA/5ZYtKTjcX6E7SXSwdSt4eSAjdbYKh8iv5v7ODDoe7evfpWtkuKtwwCyikGV0tlz+xR5As+wuyeN7NVg=',
  },
};

/** Made by Node's crypto with the real key-derivation setting every HeirFolder vault uses. */
export const GOLDEN_NODE_VAULT_DEFAULT_KDF: VaultFile = {
  format: 'kinfolio-vault',
  version: 1,
  kdf: {
    name: 'scrypt',
    N: 32768,
    r: 8,
    p: 1,
  },
  keySlots: [
    {
      role: 'owner',
      salt: 'yhiRUbm8ODGlIwW1L+UWyg==',
      iv: 'e2RnROju5i4eCNin',
      tag: 'cN8jlqa5cqXKIlfFT44Z/w==',
      ciphertext: '5VTR0ia0sh/wcv2rSvB3ExuDfH3ZwMokUnhVFq+Ze6c=',
    },
    {
      role: 'nextOfKin',
      salt: '2SZrI2P3bO5Nsbzb4KTwyw==',
      iv: 'GE6KFznl9bDnXbld',
      tag: 'KralkHU/p6McDmGVE4nPrQ==',
      ciphertext: '4lWQEeRhitqBLnspeTYO4JCYJIKW6LnrUb8W7BnTXjk=',
    },
  ],
  payload: {
    iv: 'GSQCJ7f5SPElpqEX',
    tag: 'Bnj798NimMkODH0+Y0uCZw==',
    ciphertext: 'BiKJZyfcPjBdSAsf2n3aCHjmo9k+I4ciyiyhZhvwajaDZvflxrFVoVCtC011t7ZB4c7rmcBRQ1+6RXB1tJ+WhShFAEl68Ry5sVRBmqk=',
  },
};
