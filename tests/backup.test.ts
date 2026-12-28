import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, backup } from 'node:sqlite';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

test('backup and restore CLIs round-trip the current app database and reject overwrites and unknown schemas', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aeconn-cli-'));
  const source = join(dir, 'source.sqlite');
  const snapshot = join(dir, 'snapshot.sqlite');
  const restored = join(dir, 'restored.sqlite');
  const env = { ...process.env, DATABASE_PATH: source, DEMO_PASSWORD: 'local-synthetic-fixture', LLM_PROVIDER: 'mock', VOICE_PROVIDER: 'mock', RECORDING_PROVIDER: 'mock', MAIL_MODE: 'dry_run', REVIEW_MAIL_MODE: 'dry_run', GOOGLE_DRIVE_ENABLED: 'off' };
  const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', ...args], { env, encoding: 'utf8' });
  try {
    const init = run('--input-type=module', '-e', "import { db } from './lib/db.ts'; db().close()");
    assert.equal(init.status, 0, init.stderr);
    const backed = run('scripts/backup.ts', snapshot);
    assert.equal(backed.status, 0, backed.stderr);
    const result = run('scripts/restore.ts', snapshot, restored);
    assert.equal(result.status, 0, result.stderr);
    assert.notEqual(run('scripts/restore.ts', snapshot, restored).status, 0);
    const check = new DatabaseSync(restored, {readOnly:true});
    try {
      assert.equal(check.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
      assert.ok(check.prepare('SELECT id FROM cases LIMIT 1').get());
    } finally { check.close(); }
    const unsupported = new DatabaseSync(snapshot);
    unsupported.exec('PRAGMA user_version=9999');
    unsupported.close();
    const rejected = join(dir, 'rejected.sqlite');
    assert.notEqual(run('scripts/restore.ts', snapshot, rejected).status, 0);
    assert.equal(existsSync(rejected), false);
  } finally { rmSync(dir, {recursive:true, force:true}); }
});
test('SQLite online backup preserves WAL rows, report versions and attachment bytes across restore',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'aeconn-backup-'));const source=new DatabaseSync(join(dir,'source.sqlite'));
  try {source.exec('PRAGMA journal_mode=WAL;CREATE TABLE reports(case_id TEXT, version INTEGER, pdf BLOB);');source.prepare('INSERT INTO reports VALUES(?,?,?)').run('case-test',2,Buffer.from('%PDF synthetic attachment'));
    await backup(source,join(dir,'backup.sqlite'));const backed=new DatabaseSync(join(dir,'backup.sqlite'),{readOnly:true});try{await backup(backed,join(dir,'restored.sqlite'));}finally{backed.close();}
    const restored=new DatabaseSync(join(dir,'restored.sqlite'));try{const row=restored.prepare('SELECT * FROM reports').get()!;assert.equal(row.case_id,'case-test');assert.equal(row.version,2);assert.equal(Buffer.from(row.pdf as Uint8Array).toString(),'%PDF synthetic attachment');assert.equal(restored.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok');}finally{restored.close();}
  }finally{source.close();rmSync(dir,{recursive:true,force:true});}
});
