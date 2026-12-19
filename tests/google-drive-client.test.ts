import assert from 'node:assert/strict';
import test from 'node:test';
import { GoogleDriveClient, type DriveFile } from '../lib/google-drive-client';

function file(overrides: Partial<DriveFile> = {}): DriveFile {
  return {
    id: 'file_123', name: '长期护理参考.md', mimeType: 'text/markdown', modifiedTime: '2026-11-10T01:02:03.000Z',
    version: '12', size: '123', trashed: false, webViewLink: 'https://drive.google.com/file/d/file_123/view', canDownload: true,
    ...overrides,
  };
}

function wire(value: DriveFile): object {
  const { canDownload, ...row } = value;
  return { ...row, capabilities: { canDownload } };
}

test('lists one bounded page and preserves pagination and incomplete-search state', async () => {
  const requests: Array<{ url: URL; init?: RequestInit }> = [];
  const client = new GoogleDriveClient((async (input, init) => {
    requests.push({ url: new URL(String(input)), init });
    return new Response(JSON.stringify({ files: [wire(file())], nextPageToken: 'next-token', incompleteSearch: true }));
  }) as typeof fetch);
  const result = await client.listPage('secret-access-token', 'current-token');
  assert.equal(result.files[0].name, '长期护理参考.md');
  assert.equal(result.nextPageToken, 'next-token');
  assert.equal(result.incompleteSearch, true);
  assert.equal(requests[0].url.origin, 'https://www.googleapis.com');
  assert.equal(requests[0].url.pathname, '/drive/v3/files');
  assert.equal(requests[0].url.searchParams.get('q'), 'trashed = false');
  assert.equal(requests[0].url.searchParams.get('pageSize'), '100');
  assert.equal(requests[0].url.searchParams.get('pageToken'), 'current-token');
  assert.equal(requests[0].url.searchParams.get('includeItemsFromAllDrives'), 'true');
  assert.equal(requests[0].url.searchParams.get('supportsAllDrives'), 'true');
  assert.equal(requests[0].init?.redirect, 'error');
  assert.equal(new Headers(requests[0].init?.headers).get('authorization'), 'Bearer secret-access-token');
});

test('gets metadata from a canonical id endpoint and never follows the web link', async () => {
  let requested = '';
  const metadata = file({ webViewLink: 'https://attacker.invalid/download' });
  const client = new GoogleDriveClient((async (input) => {
    requested = String(input);
    return new Response(JSON.stringify(wire(metadata)));
  }) as typeof fetch);
  const result = await client.getFile('token', metadata.id);
  assert.equal(result.webViewLink, 'https://attacker.invalid/download');
  assert.match(requested, /^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/file_123\?/);
  assert.equal(new URL(requested).searchParams.get('supportsAllDrives'), 'true');
  assert.doesNotMatch(requested, /attacker/);
  await assert.rejects(() => client.getFile('token', '../escape'), /invalid file id/);
});

test('reads native Docs and plain stored files through explicit read-only endpoints', async () => {
  const requested: string[] = [];
  const client = new GoogleDriveClient((async (input) => {
    requested.push(String(input));
    return new Response('复核后的参考资料');
  }) as typeof fetch);
  const doc = await client.readText('token', file({ mimeType: 'application/vnd.google-apps.document', size: null }));
  const plain = await client.readText('token', file());
  assert.deepEqual(doc, { text: '复核后的参考资料', version: '12' });
  assert.match(requested[0], /\/file_123\/export\?mimeType=text%2Fplain$/);
  assert.match(requested[1], /\/file_123\?alt=media$/);
  assert.equal(plain.version, '12');
});

test('rejects Sheets and other unsupported formats without making a request', async () => {
  let requests = 0;
  const client = new GoogleDriveClient((async () => { requests += 1; return new Response(''); }) as typeof fetch);
  await assert.rejects(
    () => client.readText('token', file({ mimeType: 'application/vnd.google-apps.spreadsheet' })),
    /does not support this file type/,
  );
  await assert.rejects(() => client.readText('token', file({ mimeType: 'application/pdf' })), /does not support this file type/);
  assert.equal(requests, 0);
});

test('lists folders without download capabilities and accepts an omitted empty-page payload', async () => {
  const folder={
    id:'folder_1',name:'参考资料目录',mimeType:'application/vnd.google-apps.folder',modifiedTime:'2026-11-10T01:02:03.000Z',
    version:'3',trashed:false,webViewLink:'https://drive.google.com/drive/folders/folder_1',
  };
  let call=0;
  const client=new GoogleDriveClient((async()=>{
    call+=1;
    return new Response(JSON.stringify(call===1?{files:[folder]}:{}));
  }) as typeof fetch);
  const first=await client.listPage('token');
  assert.equal(first.files[0].canDownload,false);
  assert.equal(first.incompleteSearch,false);
  assert.equal(first.nextPageToken,null);
  const empty=await client.listPage('token');
  assert.deepEqual(empty,{files:[],nextPageToken:null,incompleteSearch:false});
});

test('does not export native documents when Drive denies download capability', async () => {
  let requests=0;
  const client=new GoogleDriveClient((async()=>{requests+=1;return new Response('should not be read');}) as typeof fetch);
  await assert.rejects(
    ()=>client.readText('token',file({mimeType:'application/vnd.google-apps.document',size:null,canDownload:false})),
    /cannot be downloaded by this account/,
  );
  assert.equal(requests,0);
});

test('cancels streamed responses that exceed the content bound', async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new Uint8Array(100_000)); },
    cancel() { cancelled = true; },
  });
  const client = new GoogleDriveClient((async () => new Response(stream)) as typeof fetch);
  await assert.rejects(() => client.readText('token', file()), /exceeded the allowed size/);
  assert.equal(cancelled, true);
});

test('bounds metadata and does not expose tokens or provider response bodies in errors', async () => {
  const secret = 'very-secret-token';
  const providerBody = 'private provider diagnostic';
  const failed = new GoogleDriveClient((async () => new Response(providerBody, { status: 403 })) as typeof fetch);
  await assert.rejects(async () => failed.listPage(secret), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'Google Drive request failed with HTTP 403.');
    assert.doesNotMatch(error.message, new RegExp(secret));
    assert.doesNotMatch(error.message, new RegExp(providerBody));
    return true;
  });

  const tooMany = Array.from({ length: 101 }, (_, index) => wire(file({ id: `file_${index}` })));
  const oversizedList = new GoogleDriveClient((async () => new Response(JSON.stringify({ files: tooMany, incompleteSearch: false }))) as typeof fetch);
  await assert.rejects(() => oversizedList.listPage(secret), /invalid list metadata/);

  const redirected = new GoogleDriveClient((async () => { throw new TypeError(`redirect included ${secret}`); }) as typeof fetch);
  await assert.rejects(async () => redirected.listPage(secret), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'Google Drive request failed before a response was received.');
    return true;
  });
});
