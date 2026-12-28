import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { scenarios } from './scenarios';
import type { Case, Client, ProfileField, Settings, User } from './domain';

export const DATABASE_SCHEMA_VERSION = 10;
export const now = () => new Date().toISOString();
export const id = ():string => randomUUID();
export const pack = (value: unknown) => JSON.stringify(value);
export function unpack<T>(value: unknown): T { return JSON.parse(String(value)) as T; }
export function hashPassword(password:string) { const salt=randomBytes(16).toString('hex'); return `${salt}:${scryptSync(password,salt,64).toString('hex')}`; }
export function checkPassword(password:string,hash:string) { const [salt,key]=hash.split(':'); const expected=Buffer.from(key,'hex'); const actual=scryptSync(password,salt,64); return expected.length===actual.length && timingSafeEqual(expected,actual); }
const state = globalThis as typeof globalThis & { aeconnDb?:DatabaseSync };
export function db():DatabaseSync {
  if(state.aeconnDb) return state.aeconnDb;
  // Runtime database files are user data, never assets to trace into a Next deployment.
  const path=resolve(/* turbopackIgnore: true */ process.env.DATABASE_PATH || './data/aeconn.sqlite');
  mkdirSync(dirname(path),{recursive:true});
  const database=new DatabaseSync(path); state.aeconnDb=database;
  database.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS organizations (id TEXT PRIMARY KEY, settings TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, doc TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), doc TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS cases (id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES clients(id), owner_id TEXT NOT NULL REFERENCES users(id), reviewer_id TEXT REFERENCES users(id), doc TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS auth_sessions (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, user_id TEXT REFERENCES users(id), csrf TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'anonymous', active_case TEXT, active_interview TEXT, last_ended_case TEXT, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS interviews (id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), auth_id TEXT NOT NULL REFERENCES auth_sessions(id), state TEXT NOT NULL, entry TEXT, current_question TEXT, voice_state TEXT NOT NULL DEFAULT 'ended', incomplete INTEGER NOT NULL DEFAULT 0, deadline INTEGER, created_at TEXT NOT NULL, ended_at TEXT);
    CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), session_id TEXT NOT NULL, event_id TEXT NOT NULL, turn_id TEXT NOT NULL, role TEXT NOT NULL, doc TEXT NOT NULL, UNIQUE(session_id,event_id,role), UNIQUE(session_id,turn_id,role));
    CREATE TABLE IF NOT EXISTS profile_fields (case_id TEXT NOT NULL REFERENCES cases(id), field_key TEXT NOT NULL, doc TEXT NOT NULL, PRIMARY KEY(case_id,field_key));
    CREATE TABLE IF NOT EXISTS reports (case_id TEXT NOT NULL REFERENCES cases(id), version INTEGER NOT NULL, snapshot_id TEXT NOT NULL, doc TEXT NOT NULL, pdf BLOB NOT NULL, PRIMARY KEY(case_id,version), UNIQUE(case_id,snapshot_id));
    CREATE TABLE IF NOT EXISTS reviews (id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), doc TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY, case_id TEXT NOT NULL, report_version INTEGER NOT NULL, snapshot_id TEXT NOT NULL, recipient_fingerprint TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL, UNIQUE(case_id,report_version,recipient_fingerprint), FOREIGN KEY(case_id,report_version) REFERENCES reports(case_id,version));
    CREATE TABLE IF NOT EXISTS notification_jobs (id TEXT PRIMARY KEY, case_id TEXT NOT NULL, report_version INTEGER NOT NULL, recipient TEXT NOT NULL, notification_type TEXT NOT NULL, approval_id TEXT NOT NULL REFERENCES approvals(id), doc TEXT NOT NULL, UNIQUE(case_id,report_version,recipient,notification_type), FOREIGN KEY(case_id,report_version) REFERENCES reports(case_id,version));
    CREATE TABLE IF NOT EXISTS audit_events (id TEXT PRIMARY KEY, actor_id TEXT, case_id TEXT, action TEXT NOT NULL, metadata TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS voice_tokens (token_hash TEXT PRIMARY KEY, interview_id TEXT NOT NULL REFERENCES interviews(id), auth_id TEXT NOT NULL REFERENCES auth_sessions(id), expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS report_jobs (case_id TEXT PRIMARY KEY REFERENCES cases(id), status TEXT NOT NULL, doc TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS interview_extractions (session_id TEXT PRIMARY KEY REFERENCES interviews(id), transcript_hash TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ai_usage_calls (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), case_id TEXT NOT NULL REFERENCES cases(id), session_id TEXT, provider TEXT NOT NULL, model TEXT NOT NULL, transcription_model TEXT NOT NULL DEFAULT 'gpt-4o-mini-transcribe', operation TEXT NOT NULL, status TEXT NOT NULL, reserved_micros INTEGER NOT NULL, actual_micros INTEGER NOT NULL DEFAULT 0, budget_day_utc TEXT NOT NULL, budget_month_utc TEXT NOT NULL, rate_card_version TEXT NOT NULL, created_at TEXT NOT NULL, settled_at TEXT);
    CREATE TABLE IF NOT EXISTS ai_usage_events (id TEXT PRIMARY KEY, call_id TEXT NOT NULL REFERENCES ai_usage_calls(id), event_key TEXT NOT NULL, kind TEXT NOT NULL, request_id TEXT, input_tokens INTEGER NOT NULL DEFAULT 0, cached_input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, input_text_tokens INTEGER NOT NULL DEFAULT 0, input_audio_tokens INTEGER NOT NULL DEFAULT 0, cached_text_tokens INTEGER NOT NULL DEFAULT 0, cached_audio_tokens INTEGER NOT NULL DEFAULT 0, output_text_tokens INTEGER NOT NULL DEFAULT 0, output_audio_tokens INTEGER NOT NULL DEFAULT 0, transcription_ms INTEGER NOT NULL DEFAULT 0, estimated_usd_micros INTEGER NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(call_id,event_key));
    CREATE TABLE IF NOT EXISTS ai_usage_adjustments (id TEXT PRIMARY KEY, call_id TEXT NOT NULL REFERENCES ai_usage_calls(id), reconciliation_id TEXT NOT NULL UNIQUE, amount_micros INTEGER NOT NULL CHECK(amount_micros >= 0), charge_day_utc TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ai_usage_completion_receipts (call_id TEXT PRIMARY KEY REFERENCES ai_usage_calls(id), outcome TEXT NOT NULL CHECK(outcome IN ('settled','released')), usage_fingerprint TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ai_usage_reconciliations (id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, call_id TEXT NOT NULL REFERENCES ai_usage_calls(id), org_id TEXT NOT NULL REFERENCES organizations(id), actor_id TEXT REFERENCES users(id), method TEXT NOT NULL CHECK(method IN ('manual','automatic')), recorded_micros INTEGER NOT NULL, confirmed_micros INTEGER NOT NULL, accounted_micros INTEGER NOT NULL, released_micros INTEGER NOT NULL, evidence_ref TEXT NOT NULL, note TEXT NOT NULL, call_version TEXT NOT NULL, payload_hash TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ai_deleted_usage_daily (org_id TEXT NOT NULL REFERENCES organizations(id), day_utc TEXT NOT NULL, cost_micros INTEGER NOT NULL, PRIMARY KEY(org_id,day_utc));
    CREATE TABLE IF NOT EXISTS ai_deleted_usage_holds (org_id TEXT PRIMARY KEY REFERENCES organizations(id), cost_micros INTEGER NOT NULL, held_micros INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS recording_sessions (id TEXT PRIMARY KEY, case_id TEXT NOT NULL UNIQUE REFERENCES cases(id), owner_id TEXT NOT NULL REFERENCES users(id), auth_id TEXT NOT NULL REFERENCES auth_sessions(id), state TEXT NOT NULL, provider TEXT NOT NULL, lease_hash TEXT, consented_at TEXT NOT NULL, duration_seconds REAL NOT NULL DEFAULT 0, chunk_count INTEGER NOT NULL DEFAULT 0, transcribed_chunks INTEGER NOT NULL DEFAULT 0, incomplete INTEGER NOT NULL DEFAULT 0, error TEXT, expected_chunks INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS recording_chunks (session_id TEXT NOT NULL REFERENCES recording_sessions(id), chunk_index INTEGER NOT NULL, sha256 TEXT NOT NULL, duration_seconds REAL NOT NULL, offset_seconds REAL NOT NULL, status TEXT NOT NULL, audio BLOB, error TEXT, PRIMARY KEY(session_id,chunk_index));
    CREATE TABLE IF NOT EXISTS recording_segments (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES recording_sessions(id), chunk_index INTEGER NOT NULL, start_seconds REAL NOT NULL, end_seconds REAL NOT NULL, original_text TEXT NOT NULL, reviewed_text TEXT NOT NULL, speaker TEXT NOT NULL DEFAULT 'unclear', actor_id TEXT REFERENCES users(id));
    CREATE TABLE IF NOT EXISTS recording_extractions (session_id TEXT PRIMARY KEY REFERENCES recording_sessions(id), transcript_hash TEXT NOT NULL, message_session_id TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS messages_case ON messages(case_id);
    CREATE INDEX IF NOT EXISTS interviews_case_state ON interviews(case_id,state);
    CREATE INDEX IF NOT EXISTS recording_queue ON recording_sessions(created_at) WHERE state IN ('queued','transcribing');
    CREATE INDEX IF NOT EXISTS recording_pending ON recording_chunks(session_id,chunk_index) WHERE status='saved';
    CREATE INDEX IF NOT EXISTS recording_review ON recording_segments(session_id,chunk_index,start_seconds,id);
    CREATE INDEX IF NOT EXISTS cases_client ON cases(client_id);
    CREATE INDEX IF NOT EXISTS cases_owner ON cases(owner_id);
    CREATE INDEX IF NOT EXISTS cases_reviewer ON cases(reviewer_id);
    CREATE INDEX IF NOT EXISTS ai_usage_calls_org_day ON ai_usage_calls(org_id,budget_day_utc,status);
    CREATE INDEX IF NOT EXISTS ai_usage_calls_org_month ON ai_usage_calls(org_id,budget_month_utc,status);
    CREATE INDEX IF NOT EXISTS ai_usage_calls_case ON ai_usage_calls(case_id,status);
    CREATE TABLE IF NOT EXISTS material_documents (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), case_id TEXT NOT NULL REFERENCES cases(id), request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, state TEXT NOT NULL, doc TEXT NOT NULL, mime_type TEXT NOT NULL, original BLOB NOT NULL, UNIQUE(owner_id,request_id));
    CREATE TABLE IF NOT EXISTS material_parts (material_id TEXT NOT NULL REFERENCES material_documents(id) ON DELETE CASCADE, position INTEGER NOT NULL, state TEXT NOT NULL, mime_type TEXT NOT NULL, bytes BLOB NOT NULL, doc TEXT NOT NULL, PRIMARY KEY(material_id,position));
    CREATE TABLE IF NOT EXISTS material_versions (material_id TEXT NOT NULL REFERENCES material_documents(id) ON DELETE CASCADE, revision TEXT NOT NULL, doc TEXT NOT NULL, PRIMARY KEY(material_id,revision));
    CREATE TABLE IF NOT EXISTS material_import_jobs (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), case_id TEXT NOT NULL REFERENCES cases(id), state TEXT NOT NULL, doc TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS material_documents_owner_state ON material_documents(owner_id,state);
    CREATE UNIQUE INDEX IF NOT EXISTS material_documents_import_source ON material_documents(json_extract(doc,'$.importSource.jobId'),json_extract(doc,'$.importSource.index')) WHERE json_extract(doc,'$.importSource.jobId') IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS material_import_jobs_owner_request ON material_import_jobs(owner_id,json_extract(doc,'$.requestId'));
    CREATE INDEX IF NOT EXISTS material_import_jobs_case_state ON material_import_jobs(case_id,state);
    PRAGMA user_version=${DATABASE_SCHEMA_VERSION};
  `);
  if(!database.prepare('PRAGMA table_info(interviews)').all().some(row=>row.name==='epoch'))database.exec('ALTER TABLE interviews ADD COLUMN epoch INTEGER NOT NULL DEFAULT 0');
  for(const table of ['auth_sessions','voice_tokens']){
    if(!database.prepare(`PRAGMA table_info(${table})`).all().some(row=>row.name==='audience'))database.exec(`ALTER TABLE ${table} ADD COLUMN audience TEXT NOT NULL DEFAULT 'local'`);
    if(!database.prepare(`PRAGMA table_info(${table})`).all().some(row=>row.name==='share_run_id'))database.exec(`ALTER TABLE ${table} ADD COLUMN share_run_id TEXT`);
  }
  if(!database.prepare('PRAGMA table_info(ai_usage_calls)').all().some(row=>row.name==='transcription_model'))database.exec("ALTER TABLE ai_usage_calls ADD COLUMN transcription_model TEXT NOT NULL DEFAULT 'gpt-4o-mini-transcribe'");
  seed(database); migrateCaseNumbers(database); return database;
}
export function transaction<T>(fn:()=>T):T { const database=db(); database.exec('BEGIN IMMEDIATE'); try {const value=fn(); database.exec('COMMIT'); return value;} catch(error){database.exec('ROLLBACK');throw error;} }
export function docs<T>(sql:string,...args:(string|number|null)[]):T[] { return db().prepare(sql).all(...args).map(row=>unpack<T>(row.doc)); }
export function audit(actorId:string|null,caseId:string|null,action:string,metadata:unknown={}) { db().prepare('INSERT INTO audit_events VALUES(?,?,?,?,?,?)').run(id(),actorId,caseId,action,pack(metadata),now()); }
function seed(database:DatabaseSync) {
  if(database.prepare('SELECT id FROM organizations LIMIT 1').get()) return;
  database.exec('BEGIN IMMEDIATE');
  try {
    const settings:Settings={companyEmail:'company@aeconn.example',companyVerified:false,unreviewedSendPolicy:'pending',mailMode:'dry_run'};
    database.prepare('INSERT INTO organizations VALUES(?,?)').run('org-demo',pack(settings));
    const accountDefs=[['advisor-1','林顾问','advisor1','advisor'],['advisor-2','陈顾问','advisor2','advisor'],['charles','Charles','charles','reviewer'],['admin','系统管理员','admin','admin']] as const;
    const passwordHash=hashPassword(process.env.DEMO_PASSWORD || 'AeconnDemo!2026');
    for(const [userId,name,email,role] of accountDefs) {
      const user:User={id:userId,name,email:`${email}@aeconn.example`,role,orgId:'org-demo',emailVerified:false};
      database.prepare('INSERT INTO users VALUES(?,?,?,?,?)').run(userId,user.orgId,user.email,passwordHash,pack(user));
    }
    scenarios.forEach((scenario,index)=>{
      const clientId=`client-${index+1}`,caseId=`case-${index+1}`,ownerId=index<6?'advisor-1':'advisor-2',createdAt=now();
      const displayNames=['李明 · 退休准备','王芳 · 家庭责任','张伟 · 收入核对','陈静 · 退休现金流','刘洋 · 收入保障','赵宁 · 长期照护','周敏 · 多重目标','吴桐 · 现有保障','林悦 · 资料待补','何安 · 账户专项','徐佳 · 保留意见','郑宇 · 信息澄清'];
      const client:Client={id:clientId,name:`${displayNames[index]||scenario.name}（合成）`,birthday:'1985-06-15',gender:'不指定',phone:`+120255501${String(index).padStart(2,'0')}`,email:`client${index+1}@example.invalid`,maritalStatus:'已婚',state:'CA',language:'普通话',ownerAgentId:ownerId,consentStatus:'synthetic_demo',createdAt};
      const caseRecord:Case={id:caseId,clientId,ownerAgentId:ownerId,status:'needs_report',entry:scenario.entry,createdAt,updatedAt:createdAt,assignedReviewerId:null,reportVersion:0};
      database.prepare('INSERT INTO clients VALUES(?,?,?)').run(clientId,ownerId,pack(client));
      database.prepare('INSERT INTO cases VALUES(?,?,?,?,?)').run(caseId,clientId,ownerId,null,pack(caseRecord));
      const descriptionId=id();
      const description={id:descriptionId,caseId,sessionId:`seed-${caseId}`,eventId:descriptionId,turnId:descriptionId,role:'user',text:`合成场景：${scenario.description}`,final:true,interrupted:false,createdAt};
      database.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,?)').run(descriptionId,caseId,description.sessionId,descriptionId,descriptionId,'user',pack(description));
      for(const partial of scenario.facts) {
        const messageId=id();
        const message={id:messageId,caseId,sessionId:`seed-${caseId}`,eventId:messageId,turnId:messageId,role:'user',text:`合成自述：${partial.key} = ${partial.value ?? '未知'} ${partial.currency ?? ''} ${partial.period ?? ''}`,final:true,interrupted:false,createdAt};
        database.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,?)').run(messageId,caseId,message.sessionId,messageId,messageId,'user',pack(message));
        const fact:ProfileField={key:partial.key!,value:partial.value??null,currency:partial.currency??null,period:partial.period??null,factStatus:partial.factStatus??'reported_unverified',sourceMessageIds:[messageId],confirmedBy:null,confirmedAt:null};
        if(fact.factStatus==='confirmed'){fact.confirmedBy=ownerId;fact.confirmedAt=createdAt;}
        database.prepare('INSERT INTO profile_fields VALUES(?,?,?)').run(caseId,fact.key,pack(fact));
      }
    });
    database.exec('COMMIT');
  }catch(error){database.exec('ROLLBACK');throw error;}
}

function migrateCaseNumbers(database:DatabaseSync) {
  database.exec('BEGIN IMMEDIATE');
  try{
    const clients=database.prepare('SELECT id,doc FROM clients ORDER BY rowid').all() as {id:string;doc:string}[];
    const byClient=database.prepare('SELECT doc FROM cases WHERE client_id=? ORDER BY rowid');
    for(const row of clients){
      const client=unpack<Client>(row.doc);
      const cases=byClient.all(row.id).map(item=>unpack<Case>(item.doc));
      const used=new Set<number>();
      let candidate=cases.reduce((next,{caseNumber:n})=>Number.isSafeInteger(n)?Math.max(next,Number(n)+1):next,0);
      for(const record of cases){
        const number=record.caseNumber;
        if(!Number.isSafeInteger(number)||Number(number)<0||used.has(Number(number))){
          record.caseNumber=candidate++;
          database.prepare('UPDATE cases SET doc=? WHERE id=?').run(pack(record),record.id);
        }
        used.add(Number(record.caseNumber));
      }
      const next=Math.max(client.nextCaseNumber??0,candidate);
      if(client.nextCaseNumber!==next){client.nextCaseNumber=next;database.prepare('UPDATE clients SET doc=? WHERE id=?').run(pack(client),client.id);}
    }
    database.exec('COMMIT');
  }catch(error){database.exec('ROLLBACK');throw error;}
}
