/**
 * A small Google Drive client: only what HeirFolder's sync needs, over Drive's REST API (v3) with
 * fetch, so it runs the same on the desktop server and on a phone.
 *
 * HeirFolder asks for the `drive.file` permission only, so it can see the files it created and
 * nothing else in your Drive. It keeps them in one folder, "HeirFolder", in My Drive: one encrypted
 * vault file per synced profile. Nothing else is ever uploaded.
 */

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_FOLDER_NAME = 'HeirFolder';
/** The folder's name from when the app was called Kinfolio. The first sync after updating renames it. */
export const OLD_DRIVE_FOLDER_NAME = 'Kinfolio';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,headRevisionId,modifiedTime,trashed,appProperties';

export interface DriveEndpoints {
  /** e.g. https://www.googleapis.com/drive/v3 */
  api: string;
  /** e.g. https://www.googleapis.com/upload/drive/v3 */
  upload: string;
}

export const GOOGLE_DRIVE: DriveEndpoints = {
  api: 'https://www.googleapis.com/drive/v3',
  upload: 'https://www.googleapis.com/upload/drive/v3',
};

/** Drive's description of a file, the parts HeirFolder uses. */
export interface DriveFile {
  id: string;
  name: string;
  /** Changes every time the file's content changes: how sync tells that another device saved. */
  headRevisionId: string;
  modifiedTime: string;
  trashed?: boolean;
  appProperties?: Record<string, string>;
}

/** Someone a file is shared with. */
export interface DrivePermission {
  id: string;
  role: string;
  emailAddress?: string;
}

/** Drive answered with an error, or couldn't be reached (status 0). */
export class DriveError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }

  /** No connection, a timeout, or Google having a bad moment: worth trying again later. */
  get temporary(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

/** Gives an access token for Drive. `fresh` asks for a new one (the last was refused). */
export type TokenSource = (fresh?: boolean) => Promise<string>;

export interface DriveClientOptions {
  endpoints?: DriveEndpoints;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class DriveClient {
  private readonly endpoints: DriveEndpoints;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(
    private readonly token: TokenSource,
    options: DriveClientOptions = {},
  ) {
    this.endpoints = options.endpoints ?? GOOGLE_DRIVE;
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  /** One request, with the access token. A refused token is refreshed and the request tried once more. */
  private async request(url: string, init: RequestInit = {}, retried = false): Promise<Response> {
    const token = await this.token(retried);
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new DriveError(0, "Couldn't reach Google Drive");
    }
    if (res.status === 401 && !retried) return this.request(url, init, true);
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new DriveError(res.status, body.error?.message ?? `Google Drive answered ${res.status}`);
    }
    return res;
  }

  private async json<T>(url: string, init?: RequestInit): Promise<T> {
    return (await (await this.request(url, init)).json()) as T;
  }

  /** The signed-in Google account's email, to show which Drive HeirFolder is using. */
  async accountEmail(): Promise<string | null> {
    const about = await this.json<{ user?: { emailAddress?: string } }>(`${this.endpoints.api}/about?fields=user(emailAddress)`);
    return about.user?.emailAddress ?? null;
  }

  /**
   * The HeirFolder folder's id, making the folder if it isn't there yet. A folder from when the app
   * was called Kinfolio is renamed and reused, so its vaults and their history carry on.
   */
  async folder(): Promise<string> {
    const current = await this.folderNamed(DRIVE_FOLDER_NAME);
    if (current) return current;
    const old = await this.folderNamed(OLD_DRIVE_FOLDER_NAME);
    if (old) {
      // If the rename fails, the folder still works under its old name; the next sync tries again.
      await this.request(`${this.endpoints.api}/files/${encodeURIComponent(old)}?fields=id`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: DRIVE_FOLDER_NAME }),
      }).catch(() => undefined);
      return old;
    }
    const made = await this.json<DriveFile>(`${this.endpoints.api}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: DRIVE_FOLDER_NAME, mimeType: FOLDER_MIME }),
    });
    return made.id;
  }

  private async folderNamed(name: string): Promise<string | null> {
    const q = `name='${name}' and mimeType='${FOLDER_MIME}' and trashed=false`;
    const found = await this.json<{ files: DriveFile[] }>(
      `${this.endpoints.api}/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent('files(id,name)')}&spaces=drive`,
    );
    return found.files[0]?.id ?? null;
  }

  /** The vault files in the HeirFolder folder. */
  async list(folderId: string): Promise<DriveFile[]> {
    const q = `'${folderId}' in parents and trashed=false`;
    const res = await this.json<{ files: DriveFile[] }>(
      `${this.endpoints.api}/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent(`files(${FIELDS})`)}&spaces=drive`,
    );
    return res.files.filter((f) => f.name.endsWith('.kinfolio.json'));
  }

  /** A file's details, or null if it's gone (deleted, or in the bin). */
  async get(fileId: string): Promise<DriveFile | null> {
    try {
      const file = await this.json<DriveFile>(`${this.endpoints.api}/files/${encodeURIComponent(fileId)}?fields=${FIELDS}`);
      return file.trashed ? null : file;
    } catch (err) {
      if (err instanceof DriveError && err.status === 404) return null;
      throw err;
    }
  }

  async download(fileId: string): Promise<string> {
    return (await this.request(`${this.endpoints.api}/files/${encodeURIComponent(fileId)}?alt=media`)).text();
  }

  /**
   * An earlier version of a file, from Drive's revision history, or null if Drive no longer keeps
   * it (Drive drops old revisions after a while).
   */
  async downloadRevision(fileId: string, revisionId: string): Promise<string | null> {
    try {
      return await (await this.request(`${this.endpoints.api}/files/${encodeURIComponent(fileId)}/revisions/${encodeURIComponent(revisionId)}?alt=media`)).text();
    } catch (err) {
      if (err instanceof DriveError && err.status === 404) return null;
      throw err;
    }
  }

  /** Upload a new vault file into the folder. */
  async create(folderId: string, name: string, text: string, appProperties: Record<string, string>): Promise<DriveFile> {
    const boundary = `kinfolio-${Math.random().toString(36).slice(2)}`;
    const metadata = { name, parents: [folderId], mimeType: 'application/json', appProperties };
    const body = [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      JSON.stringify(metadata),
      `--${boundary}`,
      'Content-Type: application/json',
      '',
      text,
      `--${boundary}--`,
      '',
    ].join('\r\n');
    return this.json<DriveFile>(`${this.endpoints.upload}/files?uploadType=multipart&fields=${FIELDS}`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
  }

  /**
   * Let someone read a file: Drive emails them a link, with `message` in the email. Their Google
   * account must exist (Drive refuses an address it can't invite).
   */
  async share(fileId: string, email: string, message: string): Promise<DrivePermission> {
    const query = new URLSearchParams({ sendNotificationEmail: 'true', emailMessage: message, fields: 'id,role,emailAddress' });
    return this.json<DrivePermission>(`${this.endpoints.api}/files/${encodeURIComponent(fileId)}/permissions?${query}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'user', role: 'reader', emailAddress: email }),
    });
  }

  /** Who a file is shared with, its owner included. */
  async permissions(fileId: string): Promise<DrivePermission[]> {
    const fields = encodeURIComponent('permissions(id,role,emailAddress)');
    return (await this.json<{ permissions: DrivePermission[] }>(`${this.endpoints.api}/files/${encodeURIComponent(fileId)}/permissions?fields=${fields}`)).permissions;
  }

  /** Stop sharing a file with someone. Already stopped (or the file is gone) counts as done. */
  async unshare(fileId: string, permissionId: string): Promise<void> {
    try {
      await this.request(`${this.endpoints.api}/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permissionId)}`, { method: 'DELETE' });
    } catch (err) {
      if (err instanceof DriveError && err.status === 404) return;
      throw err;
    }
  }

  /** Replace a vault file's content. */
  async update(fileId: string, text: string): Promise<DriveFile> {
    return this.json<DriveFile>(`${this.endpoints.upload}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=${FIELDS}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: text,
    });
  }
}
