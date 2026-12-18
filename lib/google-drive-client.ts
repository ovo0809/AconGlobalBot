const DRIVE_FILES_ENDPOINT = 'https://www.googleapis.com/drive/v3/files';
const METADATA_LIMIT_BYTES = 1_000_000;
const CONTENT_LIMIT_BYTES = 256_000;
const REQUEST_TIMEOUT_MS = 10_000;
const FILE_ID_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  version: string;
  size: string | null;
  trashed: boolean;
  webViewLink: string | null;
  canDownload: boolean;
}

export interface DriveFilePage {
  files: DriveFile[];
  nextPageToken: string | null;
  incompleteSearch: boolean;
}

export interface DriveTextRead {
  text: string;
  version: string;
}

/** Narrow seam for import/review code that does not enumerate the Drive catalog. */
export interface GoogleDriveContentReader {
  getFile(accessToken: string, id: string): Promise<DriveFile>;
  readText(accessToken: string, metadata: DriveFile): Promise<DriveTextRead>;
}

type DriveFileWire = Partial<DriveFile> & { capabilities?: { canDownload?: unknown } };

function boundedString(value: unknown, label: string, maximum: number, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > maximum || (!allowEmpty && !value.trim())) {
    throw new Error(`Google Drive returned invalid ${label}.`);
  }
  return value;
}

function fileId(value: unknown): string {
  const id = boundedString(value, 'file id', 200);
  if (!FILE_ID_PATTERN.test(id)) throw new Error('Google Drive returned an invalid file id.');
  return id;
}

function safeFile(value: unknown): DriveFile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Google Drive returned invalid file metadata.');
  const row = value as DriveFileWire;
  const modifiedTime = boundedString(row.modifiedTime, 'modified time', 64);
  if (!Number.isFinite(Date.parse(modifiedTime))) throw new Error('Google Drive returned an invalid modified time.');
  const version = boundedString(row.version, 'version', 40);
  if (!/^\d+$/.test(version)) throw new Error('Google Drive returned an invalid version.');
  let size: string | null = null;
  if (row.size !== undefined && row.size !== null) {
    size = boundedString(row.size, 'file size', 30);
    if (!/^\d+$/.test(size)) throw new Error('Google Drive returned an invalid file size.');
  }
  if (typeof row.trashed !== 'boolean' || (row.capabilities?.canDownload !== undefined && typeof row.capabilities.canDownload !== 'boolean')) {
    throw new Error('Google Drive returned incomplete file metadata.');
  }
  let webViewLink: string | null = null;
  if (row.webViewLink !== undefined && row.webViewLink !== null) {
    webViewLink = boundedString(row.webViewLink, 'web view link', 2_000);
  }
  return {
    id: fileId(row.id),
    name: boundedString(row.name, 'file name', 500),
    mimeType: boundedString(row.mimeType, 'MIME type', 200),
    modifiedTime,
    version,
    size,
    trashed: row.trashed,
    webViewLink,
    canDownload: row.capabilities?.canDownload === true,
  };
}

async function readBoundedText(response: Response, maximum: number): Promise<string> {
  const declared = Number(response.headers.get('content-length') || 0);
  if (Number.isFinite(declared) && declared > maximum) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('Google Drive response exceeded the allowed size.');
  }
  if (!response.body) throw new Error('Google Drive returned an unreadable response.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      total += result.value.byteLength;
      if (total > maximum) {
        await reader.cancel('response size limit');
        throw new Error('Google Drive response exceeded the allowed size.');
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(joined);
  } catch {
    throw new Error('Google Drive returned invalid UTF-8 text.');
  }
}

function requestUrl(id?: string): URL {
  if (!id) return new URL(DRIVE_FILES_ENDPOINT);
  return new URL(`${DRIVE_FILES_ENDPOINT}/${encodeURIComponent(fileId(id))}`);
}

export class GoogleDriveClient implements GoogleDriveContentReader {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  private async request(accessToken: string, url: URL, maximum: number): Promise<string> {
    const token = boundedString(accessToken, 'access token', 8_192);
    let response: Response;
    try {
      response = await this.fetcher(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/plain;q=0.9' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        redirect: 'error',
      });
    } catch {
      throw new Error('Google Drive request failed before a response was received.');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Google Drive request failed with HTTP ${response.status}.`);
    }
    return readBoundedText(response, maximum);
  }

  async listPage(accessToken: string, pageToken?: string): Promise<DriveFilePage> {
    const url = requestUrl();
    url.searchParams.set('q', 'trashed = false');
    url.searchParams.set('pageSize', '100');
    url.searchParams.set('spaces', 'drive');
    url.searchParams.set('includeItemsFromAllDrives', 'true');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('fields', 'nextPageToken,incompleteSearch,files(id,name,mimeType,modifiedTime,version,size,trashed,webViewLink,capabilities(canDownload))');
    if (pageToken !== undefined) url.searchParams.set('pageToken', boundedString(pageToken, 'page token', 4_096));
    const raw = await this.request(accessToken, url, METADATA_LIMIT_BYTES);
    let value: unknown;
    try { value = JSON.parse(raw); } catch { throw new Error('Google Drive returned invalid metadata JSON.'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Google Drive returned invalid list metadata.');
    const row = value as { files?: unknown; nextPageToken?: unknown; incompleteSearch?: unknown };
    const files = row.files === undefined ? [] : row.files;
    const incompleteSearch = row.incompleteSearch === undefined ? false : row.incompleteSearch;
    if (!Array.isArray(files) || files.length > 100 || typeof incompleteSearch !== 'boolean') {
      throw new Error('Google Drive returned invalid list metadata.');
    }
    let nextPageToken: string | null = null;
    if (row.nextPageToken !== undefined && row.nextPageToken !== null) {
      nextPageToken = boundedString(row.nextPageToken, 'next page token', 4_096);
    }
    return { files: files.map(safeFile), nextPageToken, incompleteSearch };
  }

  async getFile(accessToken: string, id: string): Promise<DriveFile> {
    const url = requestUrl(id);
    url.searchParams.set('fields', 'id,name,mimeType,modifiedTime,version,size,trashed,webViewLink,capabilities(canDownload)');
    url.searchParams.set('supportsAllDrives', 'true');
    const raw = await this.request(accessToken, url, METADATA_LIMIT_BYTES);
    try { return safeFile(JSON.parse(raw)); }
    catch (error) {
      if (error instanceof SyntaxError) throw new Error('Google Drive returned invalid metadata JSON.');
      throw error;
    }
  }

  async readText(accessToken: string, metadata: DriveFile): Promise<DriveTextRead> {
    const file = safeFile({ ...metadata, capabilities: { canDownload: metadata.canDownload } });
    if (file.trashed) throw new Error('Google Drive file is in the trash.');
    if (!file.canDownload) throw new Error('Google Drive file cannot be downloaded by this account.');
    const url = requestUrl(file.id);
    if (file.mimeType === 'application/vnd.google-apps.document' || file.mimeType === 'application/vnd.google-apps.presentation') {
      url.pathname += '/export';
      url.searchParams.set('mimeType', 'text/plain');
    } else if (['text/plain', 'text/markdown', 'text/csv'].includes(file.mimeType)) {
      url.searchParams.set('alt', 'media');
    } else {
      throw new Error('Google Drive text extraction does not support this file type.');
    }
    const text = await this.request(accessToken, url, CONTENT_LIMIT_BYTES);
    return { text, version: file.version };
  }
}
