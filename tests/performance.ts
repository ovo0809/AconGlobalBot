// Run manually with node --import tsx tests/performance.ts. Never open the demo database.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadKnowledge } from '../lib/knowledge';
import type { Bootstrap } from '../lib/domain';

const root = mkdtempSync(join(tmpdir(), 'aeconn-bench-'));
Object.assign(process.env, {
  LLM_PROVIDER: 'mock', VOICE_PROVIDER: 'mock', KNOWLEDGE_REMOTE: 'off',
  GOOGLE_DRIVE_ENABLED: 'off', MAIL_MODE: 'dry_run', DATABASE_PATH: join(root, 'bench.sqlite'),
});
const { db, docs, transaction } = await import('../lib/db');
const { bootstrap } = await import('../lib/service');
const database = db();

async function measure(label: string, run: (i: number) => unknown, count = 60) {
  const times = [];
  for (let i = 0; i < count + 10; i++) {
    const start = performance.now();
    await run(i);
    if (i >= 10) times.push(performance.now() - start);
  }
  times.sort((a,b) => a-b);
  console.log(label, 'ms p50', times[Math.floor(count/2)].toFixed(4), 'p95', times[Math.ceil(count*0.95)-1].toFixed(4));
}

try {
  const topics = ['长期护理', '伤残收入', '年金', '人寿保险'];
  const queries = ['以后生活不能自理了怎么办', '生病不能上班怎么办', '退休收入', '人寿保险', '量子计算'];
  let bytes = 0;
  for (let i = 0; i < 60; i++) {
    const content = Array.from({length: 90}, (_, j) =>
      `${topics[i%4]} 访谈记录 ${i}-${j}，先了解家庭目标，再确认已有安排和时间。`).join('\n');
    bytes += Buffer.byteLength(content);
    writeFileSync(join(root, `fixture-${i}.txt`), content);
  }
  assert(bytes <= 512000);
  const search = (i: number) => loadKnowledge(queries[i%5] + ' ' + (10000+i), {localDirectory: root, cachePath: null, remote: false});
  const start = performance.now();
  const first = await search(0);
  console.log('source bytes', bytes, 'cold ms', (performance.now()-start).toFixed(3));
  assert.equal(first.status, 'ready');
  for (let i = 0; i < 5; i++) {
    const result = await search(i);
    assert.equal(result.status, i === 4 ? 'empty' : 'ready');
    if (i < 4) assert(result.sources.every(source => source.excerpt.includes(topics[i])));
  }
  await measure('warm loadKnowledge', search, 100);

  const response = bootstrap(new Request('http://localhost/api/bootstrap'));
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  database.exec("UPDATE auth_sessions SET user_id='advisor-1',mode='advisor'");
  const request = new Request('http://localhost/api/bootstrap?caseId=case-1', { headers: {cookie} });
  const read = () => bootstrap(request).json() as Promise<Bootstrap>;
  const before = await read();
  assert.equal(before.activeCase?.id, 'case-1');
  await measure('small bootstrap + JSON parse', read);
  transaction(() => {
    const addClient = database.prepare('INSERT INTO clients VALUES(?,?,?)');
    const addCase = database.prepare('INSERT INTO cases VALUES(?,?,?,?,?)');
    const addMessage = database.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,?)');
    for (let n = 0; n < 2000; n++) {
      const id = 'synthetic-' + n;
      addClient.run(id, 'advisor-1', JSON.stringify({...before.clients[0],id,name:id}));
      addCase.run(id,id,'advisor-1',null,JSON.stringify({...before.cases[0],id,clientId:id}));
      for (let j = 0; j < 25; j++) {
        const key = id + '-' + j;
        addMessage.run(key,id,id,key,key,'user',JSON.stringify({id:key,caseId:id,text:'合成访谈',role:'user',final:true}));
      }
    }
  });
  const after = await read();
  assert.deepEqual(after.messages,before.messages);
  assert.equal(after.cases.length, before.cases.length + 2000);
  assert.equal(after.cases[0].clientName, 'synthetic-1999');
  await measure('case history SQL + parse', () => docs('SELECT doc FROM messages WHERE case_id=? ORDER BY rowid','case-1'));
  await measure('large bootstrap + JSON parse', read, 30);
} finally {
  database.close();
  rmSync(root, {recursive:true, force:true});
}
