/** Student-facing information only. No raw project, teacher text or pricing. */
export interface StudentFacts {
  projectId: string;
  sourceRevision: number;
  title: string;
  grade: string;
  date: string | null;
  venue: string | null;
  checklist: string[];
  safety: string[];
  schedule: { time: string; activity: string }[];
  pending: string[];
}
export interface StudentStation {
  id: string;
  title: string;
  goal: string;
  question: string;
  steps: string[];
  evidencePrompt: string;
  recordPrompts: string[];
  safety?: string;
  illustrationBrief?: string;
}
export interface StudentSelection {
  stations: StudentStation[];
  reflectionPrompts: string[];
}
export interface StudentBookDraft extends StudentFacts, StudentSelection {
  schemaVersion: 1;
  draftRevision: number;
}
export interface StudentSource extends StudentFacts {
  meetingPoint: string | null;
  confirmed: Record<'date'|'venue'|'meetingPoint'|'safety',boolean>;
  stationIds: string[];
}
export interface DraftIssue { code:string; path:string; message:string }
export interface DraftAssessment { ready:boolean; issues:DraftIssue[] }
export class DraftError extends Error implements DraftIssue {
  constructor(code:string,path:string,message:string,status?:number);
  status:number; path:string; code:string;
}
export const studentSelectionSchema: Readonly<Record<string,unknown>>;
export const studentBookDraftSchema: Readonly<Record<string,unknown>>;
export function parseDraft(raw:unknown): StudentBookDraft;
export function parseSource(raw:unknown): StudentSource;
export function draftFromSelection(input:{
  source: StudentSource;
  expectedSourceRevision: number;
  expectedRevision: number;
  selection: StudentSelection;
}): StudentBookDraft;
export function saveDraft(input:{
  source: StudentSource;
  previous: StudentBookDraft|null;
  expectedRevision: number;
  actor: 'user'|'agent';
  draft: StudentBookDraft;
}): StudentBookDraft;
export function assessDraft(draft:StudentBookDraft,source:StudentSource): DraftAssessment;
export function changedPages(previous:StudentBookDraft|null,next:StudentBookDraft): number[];
