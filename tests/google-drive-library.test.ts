import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { Case, User } from '../lib/domain';
import { publicKnowledgeContext } from '../lib/knowledge-public';
const root=mkdtempSync(join(process.env.TEMP??'.','aeconn-drive-library-')); process.env.DATABASE_PATH=join(root,'drive.sqlite'); process.env.KNOWLEDGE_REMOTE='off';process.env.KNOWLEDGE_LOCAL_DIR=root;process.env.GOOGLE_DRIVE_ENABLED='off';
const user={id:'charles',name:'Charles',email:'charles@aeconn.example',role:'reviewer' as const,orgId:'org-demo',emailVerified:false};
const file=(id:string,version='1')=>({id,name:`Guide-${id}`,mimeType:'text/plain',version,modifiedTime:'2026-11-10T00:00:00Z',size:'11',trashed:false,webViewLink:null,canDownload:true});
const client=(id:string,text:string,version='1')=>({async getFile(){return file(id,version)},async readText(){return {text,version}}});
async function api(){return import('../lib/google-drive-library')};
async function setup(){const {db}=await import('../lib/db');db().prepare("UPDATE cases SET reviewer_id='charles' WHERE id IN ('case-1','case-2')").run();return {db}};
async function imported(id:string,caseId='case-1',text='approved text'){const {importDriveDocument}=await api();return importDriveDocument(user,caseId,id,'公司资料',{accessToken:'token',client:client(id,text)})}
test.beforeEach(async()=>{const {db}=await setup();const {listDriveDocuments}=await api();listDriveDocuments(user);db().prepare('DELETE FROM drive_documents').run();});
test('pending imports are absent before approval',async()=>{await setup();const {approvedDriveDocuments}=await api();const d=await imported('pending-1');assert.equal(d.state,'needs_review');assert.deepEqual(await approvedDriveDocuments('case-1',{accessToken:'token',client:client('pending-1','approved text')}),[])})
test('case and organization scope are enforced',async()=>{await setup();const {editDriveDocument,approvedDriveDocuments}=await api();let d=await imported('case-scope-1','case-1','case text');d=editDriveDocument(user,{action:'approve',id:d.id,version:d.version,confirmed:true});assert.equal((await approvedDriveDocuments('case-1',{accessToken:'token',client:client('case-scope-1','case text')})).length,1);assert.equal((await approvedDriveDocuments('case-2',{accessToken:'token',client:client('case-scope-1','case text')})).length,0);d=await imported('org-scope-1','case-1','org text');editDriveDocument(user,{action:'approve',id:d.id,version:d.version,confirmed:true,allowAcrossCases:true});assert.equal((await approvedDriveDocuments('case-2',{accessToken:'token',client:client('org-scope-1','org text')})).length,1)})
test('reviewer assignment and public access are enforced',async()=>{await setup();const {listDriveDocuments,getDriveDocument}=await api();const d=await imported('assigned-1');assert(listDriveDocuments(user).some(x=>x.id===d.id));assert.throws(()=>listDriveDocuments({...user,id:'advisor-1',role:'advisor'} as never),/仅复核/);assert.throws(()=>getDriveDocument({...user,accessScope:'public_tester'} as never,d.id),/仅复核/)})
test('soft deleted source stops retrieval',async()=>{const {db}=await setup();const {editDriveDocument,approvedDriveDocuments}=await api();const d=await imported('deleted-case-1');editDriveDocument(user,{action:'approve',id:d.id,version:d.version,confirmed:true});db().prepare("UPDATE cases SET doc=json_set(doc,'$.deletedAt','2026-11-10') WHERE id='case-1'").run();assert.deepEqual(await approvedDriveDocuments('case-1',{accessToken:'token',client:client('deleted-case-1','approved text')}),[]);db().prepare("UPDATE cases SET doc=json_remove(doc,'$.deletedAt'),reviewer_id='charles' WHERE id='case-1'").run()})
test('revision snapshots remain immutable and withdraw stops retrieval',async()=>{await setup();const {editDriveDocument,approvedDriveDocuments,getDriveDocument}=await api();let d=await imported('immutable-1','case-2','first');d=editDriveDocument(user,{action:'approve',id:d.id,version:d.version,confirmed:true,reviewedText:'first'});const r=d.revision!;d=editDriveDocument(user,{action:'save',id:d.id,version:d.version,reviewedText:'second'});d=editDriveDocument(user,{action:'approve',id:d.id,version:d.version,confirmed:true,reviewedText:'second'});assert.notEqual(d.revision,r);assert.equal((getDriveDocument(user,d.id,r) as {reviewedText:string}).reviewedText,'first');editDriveDocument(user,{action:'withdraw',id:d.id,version:d.version});assert.deepEqual(await approvedDriveDocuments('case-2',{accessToken:'token',client:client('immutable-1','second')}),[])})
test('metadata change marks needs_review',async()=>{await setup();const {editDriveDocument,approvedDriveDocuments,getDriveDocument}=await api();const d=await imported('changed-1','case-2','stable');editDriveDocument(user,{action:'approve',id:d.id,version:d.version,confirmed:true});assert.deepEqual(await approvedDriveDocuments('case-2',{accessToken:'token',client:client('changed-1','stable','2')}),[]);assert.equal((getDriveDocument(user,d.id) as {state:string}).state,'needs_review')})
test('auth failure fails closed',async()=>{await setup();const {editDriveDocument,approvedDriveDocuments}=await api();const d=await imported('auth-off-1','case-2','text');editDriveDocument(user,{action:'approve',id:d.id,version:d.version,confirmed:true});assert.deepEqual(await approvedDriveDocuments('case-2',{client:client('auth-off-1','text')}),[])})
test('async reassignment blocks import',async()=>{const {db}=await setup();const {importDriveDocument}=await api();db().prepare("UPDATE cases SET reviewer_id=NULL WHERE id='case-2'").run();await assert.rejects(()=>importDriveDocument(user,'case-2','race-1','',{accessToken:'token',client:client('race-1','text')}),/案例未分配/);db().prepare("UPDATE cases SET reviewer_id='charles' WHERE id='case-2'").run()})
test('changed file reimport is pending and unsupported or secret text rejected',async()=>{await setup();const {importDriveDocument}=await api();const first=await importDriveDocument(user,'case-2','reimport-1','',{accessToken:'token',client:client('reimport-1','old')});const second=await importDriveDocument(user,'case-2','reimport-1','',{accessToken:'token',client:client('reimport-1','new','2')});assert.notEqual(second.id,first.id);assert.equal(second.state,'needs_review');await assert.rejects(()=>importDriveDocument(user,'case-2','bad-1','',{accessToken:'token',client:{async getFile(){return {...file('bad-1'),mimeType:'video/mp4'}},async readText(){return {text:'x',version:'1'}}}}),/仅支持/);await assert.rejects(()=>importDriveDocument(user,'case-2','secret-1','',{accessToken:'token',client:client('secret-1','-----BEGIN PRIVATE KEY-----')}),/疑似包含密钥/)})
test('loadCaseKnowledge includes approved Drive source and keeps it private',async()=>{await setup();const {editDriveDocument}=await api();const {loadCaseKnowledge}=await import('../lib/material-knowledge');const d=await imported('knowledge-1','case-2','长期护理 参考内容');editDriveDocument(user,{action:'approve',id:d.id,version:d.version,confirmed:true,note:'checked'});const context=await loadCaseKnowledge('case-2','长期护理',{drive:{accessToken:'token',client:client('knowledge-1','长期护理 参考内容')}});assert(context.sources.some(source=>source.path.startsWith('drive/')));assert(!JSON.stringify(context).includes('googleapis.com'))})
test('Drive outage is surfaced as a bounded notice without source leakage',async()=>{await setup();const {editDriveDocument}=await api();const {loadCaseKnowledge}=await import('../lib/material-knowledge');const d=await imported('outage-1','case-2','长期护理');editDriveDocument(user,{action:'approve',id:d.id,version:d.version,confirmed:true,note:'checked'});const notices:string[]=[];const context=await loadCaseKnowledge('case-2','长期护理',{drive:{accessToken:'token',client:{async getFile(){throw new Error('offline')},async readText(){return {text:'',version:'1'}}},onNotice:note=>notices.push(note)}});assert(context.status==='ready'||context.status==='stale'||context.status==='unavailable');assert(notices.length>=1||!context.sources.some(source=>source.path.startsWith('drive/')))})

test('organization references exclude public tester and foreign organization targets',async()=>{
  const {db}=await setup(),{editDriveDocument,approvedDriveDocuments}=await api();
  const doc=await imported('private-reference');editDriveDocument(user,{action:'approve',id:doc.id,version:doc.version,confirmed:true,allowAcrossCases:true});
  const {unpack,pack}=await import('../lib/db');
  const base=unpack<Case>(db().prepare('SELECT doc FROM cases WHERE id=?').get('case-1')!.doc);
  for(const [suffix,orgId,scope] of [['public','org-demo','public_tester'],['foreign','org-foreign',undefined]] as const){
    if(orgId!=='org-demo')db().prepare('INSERT OR IGNORE INTO organizations VALUES(?,?)').run(orgId,'{}');
    const owner:User={id:'drive-owner-'+suffix,name:'Synthetic',email:`drive-${suffix}@example.invalid`,role:'advisor',orgId,emailVerified:false,...(scope?{accessScope:scope}:{})};
    db().prepare('INSERT INTO users VALUES(?,?,?,?,?)').run(owner.id,orgId,owner.email,'synthetic-unused',pack(owner));
    const target={...base,id:'drive-case-'+suffix,clientId:'drive-client-'+suffix,ownerAgentId:owner.id,assignedReviewerId:undefined};
    db().prepare('INSERT INTO clients VALUES(?,?,?)').run(target.clientId,owner.id,'{}');
    db().prepare('INSERT INTO cases VALUES(?,?,?,?,?)').run(target.id,target.clientId,owner.id,null,pack(target));
    assert.deepEqual(await approvedDriveDocuments(target.id,{accessToken:'token',client:client('private-reference','approved text')}),[]);
  }
});
test('in-flight source withdrawal or reapproval wins over old metadata fetch',async()=>{
  const {editDriveDocument,approvedDriveDocuments,getDriveDocument}=await api();
  for(const action of ['withdraw','approve'] as const){
    let doc=await imported('race-'+action);doc=editDriveDocument(user,{action:'approve',id:doc.id,version:doc.version,confirmed:true});
    const initialRevision=doc.revision;
    const sources=await approvedDriveDocuments('case-1',{accessToken:'token',client:{
      async getFile(_token,id){if(id===doc.file.id)editDriveDocument(user,{action,id:doc.id,version:doc.version,confirmed:true,reviewedText:'new approved text'});return file(id);},
      async readText(){throw new Error('retrieval must not read body');},
    }});
    assert(!sources.some(source=>source.path.includes(doc.id)));
    const current=getDriveDocument(user,doc.id);assert.equal(current.state,action==='withdraw'?'withdrawn':'approved');
    if(action==='approve')assert.notEqual(current.revision,initialRevision,'concurrent new approval remains approved');
  }
});
test('revoking assignment or reviewer role during import prevents persistence',async()=>{
  const {db}=await setup(),{importDriveDocument,listDriveDocuments}=await api(),{pack,unpack}=await import('../lib/db');
  const current=unpack<User>(db().prepare('SELECT doc FROM users WHERE id=?').get(user.id)!.doc);
  for(const action of ['assignment','role']){
    try{
      await assert.rejects(()=>importDriveDocument(user,'case-2','import-race-'+action,'',{accessToken:'token',client:{
        async getFile(_token,id){return file(id);},
        async readText(){if(action==='assignment')db().prepare("UPDATE cases SET reviewer_id=NULL WHERE id='case-2'").run();else db().prepare('UPDATE users SET doc=? WHERE id=?').run(pack({...current,role:'advisor'}),user.id);return {text:'new source',version:'1'};},
      }}));
    }finally{db().prepare('UPDATE users SET doc=? WHERE id=?').run(pack(current),user.id);db().prepare("UPDATE cases SET reviewer_id='charles' WHERE id='case-2'").run();}
    assert(!listDriveDocuments(user).some(doc=>doc.file.id==='import-race-'+action));
  }
});
test('import rejects version changes between metadata and content reads',async()=>{
  const {importDriveDocument,listDriveDocuments}=await api();let reads=0;
  await assert.rejects(()=>importDriveDocument(user,'case-1','changing-source','',{accessToken:'token',client:{
    async getFile(){return file('changing-source',++reads===1?'1':'2');},async readText(){return {text:'content',version:'1'};},
  }}),error=>error instanceof Error&&error.message.includes('变化'));
  assert.equal(listDriveDocuments(user).length,0);
});
test('outage notice and unavailable state are retained in shared knowledge context',async()=>{
  const {editDriveDocument}=await api(),{loadCaseKnowledge}=await import('../lib/material-knowledge');
  const doc=await imported('strict-outage','case-1','长期护理参考资料');editDriveDocument(user,{action:'approve',id:doc.id,version:doc.version,confirmed:true});
  const context=await loadCaseKnowledge('case-1','长期护理',{drive:{accessToken:'token',client:{async getFile(){throw new Error('private-vendor-text');},async readText(){throw new Error('not called');}}}});
  assert.equal(context.status,'unavailable');assert.equal(context.sources.length,0);assert(context.notices.some(notice=>notice.includes('Drive')));assert(!JSON.stringify(context).includes('private-vendor-text'));
});
test('approved sources stay private and logical deletion retains historical audit snapshot',async()=>{
  const {editDriveDocument,approvedDriveDocuments,getDriveDocument}=await api(),{selectKnowledgeSources}=await import('../lib/knowledge');
  let doc=await imported('private-snapshot','case-1','长期护理 家庭照顾安排');doc=editDriveDocument(user,{action:'approve',id:doc.id,version:doc.version,confirmed:true});
  const documents=await approvedDriveDocuments('case-1',{accessToken:'token',client:client('private-snapshot','长期护理')});
  const sources=selectKnowledgeSources(documents,'长期护理');assert(sources.length);assert.equal(publicKnowledgeContext({status:'ready',revision:'a'.repeat(64),sources,notices:[]}),undefined);
  const snapshot=getDriveDocument(user,doc.id,doc.revision);editDriveDocument(user,{action:'delete',id:doc.id,version:doc.version,confirmed:true});
  assert.deepEqual(await approvedDriveDocuments('case-1',{accessToken:'token',client:client('private-snapshot','长期护理')}),[]);assert.deepEqual(getDriveDocument(user,doc.id,doc.revision),snapshot);
});
test('spoken LTC question retrieves only the approved case revision until withdrawal', async () => {
  const { editDriveDocument } = await api();
  const { loadCaseKnowledge } = await import('../lib/material-knowledge');
  const id = 'synthetic-ltc';
  const raw = '长期护理：合成初稿。';
  const reviewed = '长期护理：核对持续照护需求与既有安排。';
  const doc = await imported(id, 'case-2', raw);
  const query = '失去自理能力后请人照顾怎么办';
  const lookup = (caseId = 'case-2', text = query) => loadCaseKnowledge(caseId, text, {
    drive: { accessToken: 'token', client: client(id, raw) },
  });
  assert.deepEqual((await lookup()).sources, []);
  const approved = editDriveDocument(user, {
    action: 'approve', id: doc.id, version: doc.version, confirmed: true, reviewedText: reviewed,
  });
  const context = await lookup();
  assert.equal(context.sources.length, 1);
  const [source] = context.sources;
  assert.equal(source.revision, approved.revision);
  assert.match(source.excerpt, /持续照护需求/);
  assert.doesNotMatch(source.excerpt, /合成初稿/);
  assert.equal(publicKnowledgeContext(context), undefined);
  assert.deepEqual((await lookup('case-1')).sources, []);
  assert.deepEqual((await lookup('case-2', '量子计算')).sources, []);
  editDriveDocument(user, { action: 'withdraw', id: doc.id, version: approved.version });
  assert.deepEqual((await lookup()).sources, []);
});
