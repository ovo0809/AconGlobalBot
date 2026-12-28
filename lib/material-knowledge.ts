import { createHash } from 'node:crypto';
import { loadKnowledge, rankKnowledgeSourcesWithPriority, selectKnowledgeSources, type KnowledgeContext } from './knowledge';
import { approvedMaterialDocuments } from './materials';
import { approvedDriveDocuments, type DriveReadOptions } from './google-drive-library';

/** Approved uploads follow their saved case/review scope, never the shared GitHub cache. */
export async function loadCaseKnowledge(caseId:string,query:string,options:{drive?:DriveReadOptions}={}):Promise<KnowledgeContext>{
  const remote=await loadKnowledge(query);
  const driveNotices:string[]=[];
  const documents=[...approvedMaterialDocuments(caseId),...await approvedDriveDocuments(caseId,{...options.drive,query,onNotice:notice=>{driveNotices.push(notice);options.drive?.onNotice?.(notice);}})];
  const personal=selectKnowledgeSources(documents,query);
  if(!personal.length)return {...remote,status:driveNotices.length?(remote.sources.length?'stale':'unavailable'):remote.status,notices:[...new Set([...remote.notices,...driveNotices])]};
  // Approved material belongs to this organization/case and has already passed
  // human review. Reserve up to three result slots for relevant approved sources so a
  // broad public cache cannot crowd them out of a customer-specific answer.
  const sources=rankKnowledgeSourcesWithPriority(personal,remote.sources,query);
  const revision=createHash('sha256').update(JSON.stringify(sources.map(source=>[source.id,source.revision]))).digest('hex');
  return {revision,sources,status:driveNotices.length||remote.status==='stale'?'stale':'ready',notices:[...new Set([...remote.notices.filter(notice=>!notice.includes('没有找到')&&!notice.includes('没有可检索')),...driveNotices])]};
}
