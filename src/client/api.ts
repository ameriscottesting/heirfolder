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
import type { DeleteProfileInput, NewProfileInput, ProfileInfo } from '../shared/profiles.js';
import type { ImportKind, ImportPreview, ImportRow } from '../shared/import.js';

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

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  if (res.status === 204) return undefined as T;
  const json = (await res.json().catch(() => ({}))) as { error?: string; fields?: Record<string, string> };
  if (!res.ok) throw new ApiError(res.status, json.error ?? `Request failed (${res.status})`, json.fields, json);
  return json as T;
}

export interface SessionInfo {
  role: Role;
  ownerName: string;
  /** The server's date (YYYY-MM-DD), so forms and the API agree on "today". */
  today: string;
  /** The profile this session opened. */
  profile: ProfileInfo;
}

export const api = {
  profiles: () => call<ProfileInfo[]>('GET', '/api/profiles'),
  createProfile: (input: NewProfileInput) => call<ProfileInfo>('POST', '/api/profiles', input),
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
  previewImport: (kind: ImportKind, csv: string) => call<ImportPreview>('POST', `/api/import/${kind}/preview`, { csv }),
  importRecords: (kind: ImportKind, csv: string, skipInvalid = false) =>
    call<ImportResult>('POST', `/api/import/${kind}`, skipInvalid ? { csv, skipInvalid } : { csv }),
};

export const importTemplateUrl = (kind: ImportKind) => `/api/import/${kind}/template`;
