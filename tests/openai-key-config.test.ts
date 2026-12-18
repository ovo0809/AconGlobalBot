import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const skipNoWin = process.platform !== 'win32';
const scriptPath = resolve('scripts/configure-openai-key.ps1');
const account = 'charles-reviewer@example.invalid';
const syntheticKey = 'sk-proj-synthetic-key-for-tests-00000001';

function quotePowerShell(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

async function runPowerShell(directory: string, body: string) {
  const runner = join(directory, `invoke-${randomUUID()}.ps1`);
  await writeFile(runner, [
    "$ErrorActionPreference = 'Stop'",
    `. ${quotePowerShell(scriptPath)} -Account ${quotePowerShell(account)}`,
    body,
  ].join('\r\n'), 'utf8');
  return spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', runner], {
    cwd: directory,
    encoding: 'utf8',
  });
}

async function fixture(content: string) {
  const directory = await mkdtemp(join(tmpdir(), 'aeconn-openai-key-'));
  const envPath = join(directory, '.env.local');
  const statusPath = join(directory, 'tmp', 'status.json');
  await mkdir(join(directory, 'tmp'));
  await writeFile(envPath, content, 'utf8');
  return { directory, envPath, statusPath };
}

const approvedEnv = [
  '# synthetic fixture only',
  'CUSTOM_SETTING=keep=this-value',
  'OPENAI_API_KEY=sk-old-synthetic-key-000000000001',
  'LLM_PROVIDER=openai',
  'OPENAI_API_KEY=sk-old-synthetic-key-000000000002',
  'VOICE_PROVIDER=openai',
  'RECORDING_PROVIDER=openai',
  'MAIL_MODE=send',
  'AI_CASE_BUDGET_USD=8',
  'AI_DAILY_BUDGET_USD=40',
  'AI_MONTHLY_BUDGET_USD=160',
  '',
].join('\r\n');

test('secure helper preserves approved budgets and unrelated lines while normalizing safe runtime settings', { skip: skipNoWin }, async t => {
  const item = await fixture(approvedEnv);
  t.after(() => rm(item.directory, { recursive: true, force: true }));
  const result = await runPowerShell(item.directory, [
    `$key = ConvertTo-AeconnSecureString -Value ${quotePowerShell(syntheticKey)}`,
    `$result = Save-AeconnOpenAIKeyConfiguration -EnvPath ${quotePowerShell(item.envPath)} -ApiKey $key -Account ${quotePowerShell(account)} -OrganizationId 'org-synthetic' -ProjectId 'proj-synthetic' -StatusPath ${quotePowerShell(item.statusPath)}`,
    '[Console]::Out.Write(($result | ConvertTo-Json -Compress))',
  ].join('\r\n'));
  assert.equal(result.status, 0, result.stderr);
  assert(!result.stdout.includes(syntheticKey));
  assert(!result.stderr.includes(syntheticKey));

  const saved = await readFile(item.envPath, 'utf8');
  assert.equal((saved.match(/^OPENAI_API_KEY=/gm) ?? []).length, 1);
  assert(saved.includes(`OPENAI_API_KEY=${syntheticKey}`));
  assert(saved.includes('CUSTOM_SETTING=keep=this-value'));
  assert(saved.includes('LLM_PROVIDER=mock'));
  assert(saved.includes('VOICE_PROVIDER=mock'));
  assert(saved.includes('RECORDING_PROVIDER=mock'));
  assert(saved.includes('MAIL_MODE=dry_run'));
  assert(saved.includes('AI_CASE_BUDGET_USD=8'));
  assert(saved.includes('AI_DAILY_BUDGET_USD=40'));
  assert(saved.includes('AI_MONTHLY_BUDGET_USD=160'));

  const status = JSON.parse(await readFile(item.statusPath, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(Object.keys(status).sort(), ['account', 'cancelled', 'org', 'project', 'saved', 'time']);
  assert.equal(status.saved, true);
  assert.equal(status.cancelled, false);
  assert.equal(status.account, account);
  assert.equal(status.project, 'proj-synthetic');
  assert.equal(status.org, 'org-synthetic');
  assert(!JSON.stringify(status).includes(syntheticKey));
});

test('secure helper rejects reuse, whitespace injection, and changed budgets without touching the source', { skip: skipNoWin }, async t => {
  const scenarios = [
    {
      name: 'same key',
      content: approvedEnv.replace('sk-old-synthetic-key-000000000001', syntheticKey),
      expression: quotePowerShell(syntheticKey),
    },
    {
      name: 'newline injection',
      content: approvedEnv,
      expression: `(${quotePowerShell('sk-proj-synthetic')} + [Environment]::NewLine + ${quotePowerShell('injected')})`,
    },
    {
      name: 'budget mismatch',
      content: approvedEnv.replace('AI_CASE_BUDGET_USD=8', 'AI_CASE_BUDGET_USD=9'),
      expression: quotePowerShell(syntheticKey),
    },
  ];
  for (const scenario of scenarios) {
    const item = await fixture(scenario.content);
    t.after(() => rm(item.directory, { recursive: true, force: true }));
    const before = await readFile(item.envPath, 'utf8');
    const result = await runPowerShell(item.directory, [
      `$key = ConvertTo-AeconnSecureString -Value ${scenario.expression}`,
      'try {',
      `  Save-AeconnOpenAIKeyConfiguration -EnvPath ${quotePowerShell(item.envPath)} -ApiKey $key -Account ${quotePowerShell(account)} -StatusPath ${quotePowerShell(item.statusPath)} | Out-Null`,
      '  exit 0',
      '} catch {',
      "  [Console]::Error.Write('SAFE_FAILURE')",
      '  exit 23',
      '}',
    ].join('\r\n'));
    assert.equal(result.status, 23, `${scenario.name}: ${result.stderr}`);
    assert.equal(result.stderr, 'SAFE_FAILURE');
    assert(!result.stdout.includes(syntheticKey));
    assert.equal(await readFile(item.envPath, 'utf8'), before);
  }
});

test('an atomic replacement failure leaves the original configuration unchanged', { skip: skipNoWin }, async t => {
  const item = await fixture(approvedEnv);
  t.after(() => rm(item.directory, { recursive: true, force: true }));
  const before = await readFile(item.envPath, 'utf8');
  const result = await runPowerShell(item.directory, [
    `$key = ConvertTo-AeconnSecureString -Value ${quotePowerShell(syntheticKey)}`,
    'try {',
    `  Save-AeconnOpenAIKeyConfiguration -EnvPath ${quotePowerShell(item.envPath)} -ApiKey $key -Account ${quotePowerShell(account)} -StatusPath ${quotePowerShell(item.statusPath)} -SimulateReplaceFailure | Out-Null`,
    '  exit 0',
    '} catch {',
    "  [Console]::Error.Write('SAFE_FAILURE')",
    '  exit 23',
    '}',
  ].join('\r\n'));
  assert.equal(result.status, 23, result.stderr);
  assert.equal(result.stderr, 'SAFE_FAILURE');
  assert.equal(await readFile(item.envPath, 'utf8'), before);
  assert.deepEqual((await readdir(item.directory)).filter(name => /^\.env\.[0-9a-f]{32}\.tmp$/.test(name)), []);
});

test('status failure reports that the key was already saved and does not misreport rollback', { skip: skipNoWin }, async t => {
  const item = await fixture(approvedEnv);
  t.after(() => rm(item.directory, { recursive: true, force: true }));
  const blockedDirectory = join(item.directory, 'status-blocker');
  await writeFile(blockedDirectory, 'synthetic blocker', 'utf8');
  const result = await runPowerShell(item.directory, [
    `$key = ConvertTo-AeconnSecureString -Value ${quotePowerShell(syntheticKey)}`,
    'try {',
    `  Save-AeconnOpenAIKeyConfiguration -EnvPath ${quotePowerShell(item.envPath)} -ApiKey $key -Account ${quotePowerShell(account)} -StatusPath ${quotePowerShell(join(blockedDirectory, 'status.json'))} | Out-Null`,
    '  exit 0',
    '} catch {',
    "  [Console]::Error.Write($_.Exception.Message)",
    '  exit 24',
    '}',
  ].join('\r\n'));
  assert.equal(result.status, 24, result.stderr);
  assert.equal(result.stderr, 'The API key was saved, but the status file could not be updated.');
  const saved = await readFile(item.envPath, 'utf8');
  assert(saved.includes(`OPENAI_API_KEY=${syntheticKey}`));
  assert(!result.stderr.includes(syntheticKey));
});

test('dialog callbacks share saved state so closing cannot overwrite success as cancellation', async () => {
  const source = await readFile(scriptPath, 'utf8');
  assert(source.includes('$dialogState = [pscustomobject]@{ Saved = $false }'));
  assert(source.includes('$dialogState.Saved = $true'));
  assert(source.includes('if (-not $dialogState.Saved)'));
  assert(!source.includes('$completed'));
});
