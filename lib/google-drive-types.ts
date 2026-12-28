export type { DriveFile } from './google-drive-client';
import type { DriveFile } from './google-drive-client';

export type DriveDocumentState='needs_review'|'approved'|'withdrawn'|'deleted';
export interface DriveDocumentEvent {at:string;actorId:string;action:string;note:string}
export interface DriveDocument {
  id:string;caseId:string;title:string;file:DriveFile;state:DriveDocumentState;
  version:number;originalText:string;reviewedText:string;sourceNote:string;
  scope:'case'|'organization';revision?:string;events:DriveDocumentEvent[];
  researchExcerpt?:boolean;checkedAt?:string;notice?:string;
}
export interface DriveSnapshot extends Omit<DriveDocument,'version'|'state'|'events'|'reviewedText'> {
  revision:string;version:number;state:'approved';reviewedText:string;approvedBy:string;approvedAt:string;
}
export interface DriveKnowledgeDocument {title:string;path:string;url:string;revision:string;content:string;reviewStatus:'reference_only'}
