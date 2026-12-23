import type {
  Asset,
  AssetInput,
  Contact,
  ContactInput,
  DocumentInput,
  DocumentRecord,
  ExchangeRates,
  GuideStep,
  GuideStepInput,
  NetWorthSummary,
  RateUpdateStatus,
  Role,
  Settings,
  VaultData,
} from '../shared/types.js';
import type { DeleteProfileInput, ImportVaultInput, NewProfileInput, ProfileInfo } from '../shared/profiles.js';
import type { FamilyPassphraseInfo, FamilyPassphrases } from '../shared/family.js';
import type { PickResult, SharedCopyStatus } from '../shared/shared-copy.js';
import type { DriveVaults, MergePreview, SyncChoice, SyncStatus } from '../shared/sync.js';
import { buildTemplateCsv, type ImportKind, type ImportPreview, type ImportRow } from '../shared/import.js';

export interface ImportResult {
  imported: number;
  ids: string[];
  /** Rows left out because they had problems (only when skipping was asked for). */
  skipped: Pick<ImportRow, 'row' | 'values' | 'errors'>[];
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly fields: Record<string, string> = {},
    /** The whole JSON body of the failed response. */
    readonly body: unknown = undefined,
  ) {
    super(message);
  }
}

/** A JSON response: its status and parsed body (undefined when it has none). */
export interface TransportResponse {
  status: number;
  body: unknown;
}

/**
 * How requests reach HeirFolder's API. The desktop app calls its localhost server; a build with no
 * server (src/client/local.ts) answers them in the page itself.
 */
export type Transport = (method: string, path: string, body?: unknown, signal?: AbortSignal) => Promise<TransportResponse>;

const fetchTransport: Transport = async (method, path, body, signal) => {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
    // Keep out of the browser's cache altogether. The server already says "no-store", but the browser
    // only learns that from the answer: until then, a second request for the same address waits its
    // turn behind the first, for up to 20 seconds in Edge and Chrome if the first one is stuck.
    cache: 'no-store',
    signal,
  });
  if (res.status === 204) return { status: 204, body: undefined };
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

let transport: Transport = fetchTransport;
let serverless = false;

/** True when HeirFolder runs with no server (the Android app): vaults are kept on this device. */
export const isServerless = () => serverless;

/** Answer API calls in the page instead of over HTTP. Call before the app starts. */
export function useLocalTransport(local: Transport): void {
  transport = local;
  serverless = true;
}

async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await transport(method, path, body, signal);
  if (res.status === 204) return undefined as T;
  const json = (res.body ?? {}) as { error?: string; fields?: Record<string, string> };
  if (res.status < 200 || res.status >= 300) {
    throw new ApiError(res.status, json.error ?? `Request failed (${res.status})`, json.fields, json);
  }
  // A successful answer can be null ("there isn't one"): keep it, so callers can tell.
  return (res.body === undefined ? {} : res.body) as T;
}

export interface SessionInfo {
  role: Role;
  ownerName: string;
  /** The server's date (YYYY-MM-DD), so forms and the API agree on "today". */
  today: string;
  /** The profile this session opened. */
  profile: ProfileInfo;
}

/**
 * The sharing check waits on Google, which can take a while. Only the newest one is kept: a browser
 * holds six connections to a server at most, so checks piling up would hold up every other page.
 */
let sharingCheck: AbortController | null = null;

export const api = {
  profiles: () => call<ProfileInfo[]>('GET', '/api/profiles'),
  createProfile: (input: NewProfileInput) => call<ProfileInfo>('POST', '/api/profiles', input),
  importVault: (input: ImportVaultInput) => call<ProfileInfo>('POST', '/api/profiles/import', input),
  renameProfile: (id: string, name: string) => call<ProfileInfo>('PATCH', `/api/profiles/${encodeURIComponent(id)}`, { name }),
  deleteProfile: (id: string, input: DeleteProfileInput) =>
    call<void>('DELETE', `/api/profiles/${encodeURIComponent(id)}`, input),
  signIn: (profileId: string, passphrase: string) => call<SessionInfo>('POST', '/api/session', { profileId, passphrase }),
  session: () => call<SessionInfo>('GET', '/api/session'),
  signOut: () => call<void>('DELETE', '/api/session'),
  vault: () => call<VaultData>('GET', '/api/vault'),
  summary: () => call<NetWorthSummary>('GET', '/api/summary'),
  saveAsset: (input: AssetInput, id?: string) =>
    id ? call<Asset>('PUT', `/api/assets/${id}`, input) : call<Asset>('POST', '/api/assets', input),
  deleteAsset: (id: string) => call<void>('DELETE', `/api/assets/${id}`),
  saveContact: (input: ContactInput, id?: string) =>
    id ? call<Contact>('PUT', `/api/contacts/${id}`, input) : call<Contact>('POST', '/api/contacts', input),
  deleteContact: (id: string) => call<void>('DELETE', `/api/contacts/${id}`),
  saveDocument: (input: DocumentInput, id?: string) =>
    id
      ? call<DocumentRecord>('PUT', `/api/documents/${id}`, input)
      : call<DocumentRecord>('POST', '/api/documents', input),
  deleteDocument: (id: string) => call<void>('DELETE', `/api/documents/${id}`),
  saveStep: (input: GuideStepInput, id?: string) =>
    id ? call<GuideStep>('PUT', `/api/guide-steps/${id}`, input) : call<GuideStep>('POST', '/api/guide-steps', input),
  deleteStep: (id: string) => call<void>('DELETE', `/api/guide-steps/${id}`),
  saveRates: (rates: ExchangeRates) => call<ExchangeRates>('PUT', '/api/rates', rates),
  rateStatus: () => call<RateUpdateStatus | null>('GET', '/api/rates/status'),
  refreshRates: () => call<{ status: RateUpdateStatus; rates: ExchangeRates }>('POST', '/api/rates/refresh'),
  saveSettings: (settings: Partial<Settings>) => call<Settings>('PUT', '/api/settings', settings),
  familyPassphrases: () => call<FamilyPassphrases>('GET', '/api/family-passphrases'),
  addFamilyPassphrase: (input: { name: string; passphrase: string }) => call<FamilyPassphraseInfo>('POST', '/api/family-passphrases', input),
  /** Rename one; a passphrase set before HeirFolder kept one per person also needs `passphrase`, to confirm it. */
  updateFamilyPassphrase: (id: string, input: { name: string; passphrase?: string }) =>
    call<FamilyPassphraseInfo>('PATCH', `/api/family-passphrases/${encodeURIComponent(id)}`, input),
  removeFamilyPassphrase: (id: string) => call<void>('DELETE', `/api/family-passphrases/${encodeURIComponent(id)}`),
  /** Share the vault in Google Drive with this person's Google account. */
  shareWithFamily: (id: string, email: string) =>
    call<FamilyPassphraseInfo>('POST', `/api/family-passphrases/${encodeURIComponent(id)}/share`, { email }),
  stopSharing: (id: string) => call<FamilyPassphraseInfo>('DELETE', `/api/family-passphrases/${encodeURIComponent(id)}/share`),
  /** Whether each share still stands in Drive: true, false, or null when it couldn't be checked. */
  familySharing: () => {
    sharingCheck?.abort();
    sharingCheck = new AbortController();
    return call<{ active: Record<string, boolean | null> }>('GET', '/api/family-passphrases/sharing', undefined, sharingCheck.signal);
  },
  previewImport: (kind: ImportKind, csv: string) => call<ImportPreview>('POST', `/api/import/${kind}/preview`, { csv }),
  importRecords: (kind: ImportKind, csv: string, skipInvalid = false) =>
    call<ImportResult>('POST', `/api/import/${kind}`, skipInvalid ? { csv, skipInvalid } : { csv }),
  /** Phone only: vaults in Google Drive that aren't on this device yet. */
  driveVaults: () => call<DriveVaults>('GET', '/api/sync/drive'),
  /** Phone launch screen: sign in to Google, then the vaults in Drive. */
  connectDriveHere: () => call<DriveVaults>('POST', '/api/sync/connect'),
  openFromDrive: (input: { fileId: string; name: string; passphrase: string }) => call<ProfileInfo>('POST', '/api/sync/drive/open', input),
  syncStatus: () => call<SyncStatus>('GET', '/api/sync'),
  /** Whether Google's file picker can be shown here, to open a vault someone shared. */
  sharedAvailable: () => call<{ canPick: boolean }>('GET', '/api/shared/available'),
  /** Desktop: the picker's address to go to. Phone: shows the picker, gives the files picked. */
  pickShared: () => call<PickResult>('POST', '/api/shared/pick'),
  openShared: (input: { fileId: string; name: string; passphrase: string }) => call<ProfileInfo>('POST', '/api/shared/open', input),
  /** The open profile's shared copy, or null if it isn't one. */
  sharedCopy: () => call<SharedCopyStatus | null>('GET', '/api/shared'),
  refreshShared: () => call<SharedCopyStatus | null>('POST', '/api/shared/refresh'),
  /** Desktop: the address of Google's sign-in page. Phone: signs in, then the new status. */
  connectDrive: () => call<{ url: string } | SyncStatus>('POST', '/api/sync/connect'),
  disconnectDrive: () => call<SyncStatus>('DELETE', '/api/sync'),
  startSync: () => call<SyncStatus>('POST', '/api/sync/profile'),
  stopSync: () => call<SyncStatus>('DELETE', '/api/sync/profile'),
  syncNow: () => call<SyncStatus>('POST', '/api/sync/now'),
  mergePreview: () => call<MergePreview>('GET', '/api/sync/merge'),
  resolveSync: (choice: SyncChoice, picks?: Record<string, 'device' | 'drive'>) =>
    call<SyncStatus & { added?: ProfileInfo; signedOut: boolean; linksRemoved?: number }>('POST', '/api/sync/resolve', picks ? { choice, picks } : { choice }),
};

/**
 * Where the "Download the template" link points. With a server it's the server's download; with no
 * server the same file is made here (the template never depends on the vault).
 */
export function importTemplateUrl(kind: ImportKind): string {
  if (!serverless) return `/api/import/${kind}/template`;
  return URL.createObjectURL(new Blob([`\uFEFF${buildTemplateCsv(kind)}`], { type: 'text/csv;charset=utf-8' }));
}
