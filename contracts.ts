export type Source = { path: string; text: string }
export type Input = { kind: 'folder' | 'zip' | 'git' | 'diff'; files?: Source[]; archive?: string; patch?: string; commit?: string }
export type Snapshot = { kind?:Input['kind']; patch?:string; files: Source[]; excluded: string[]; digest: string; partial: boolean }
export type Finding = { path: string; line: number; quote: string; message: string }
export type ScanProgress = {path:string; through:number}[]
export type Producer = {node:string; rules:string; policy:string; renderer:string}
export type Draft = { version?:number; producer?:Producer; scanned?:ScanProgress; findings: Finding[]; summary: string; warning: string; outcome: 'insufficient' | 'defect'; calls: number; tokens: number | null }
export type AttemptFailure = 'storage_failed'|'worker_failed'
export type Attempt = {id:string; number:number; startedAt:number; finishedAt?:number; outcome?:AttemptFailure|'completed'|'cancelled'}
export type Inspection = {
  actorId:string; digest:string; decision:'needs_evidence'|'correction_required'; note:string; at:string
}
export type ReportRecord = { draftDigest?:string; inspections?:Inspection[] }
export type QueueTime = {since:number; backlogMs:number; estimateMs:number; warnedAt?:number}
export type Ownership = { owner: {id:string;department:'testing'|'data'}; level:number; small:boolean; approvedBy?:string; expiresAt:number; attempt?:Attempt }
export type Review = Partial<Ownership> & ReportRecord & { id: string; revision: number; requirement: string; snapshot: Snapshot; state: 'pending' | 'waiting' | 'queued' | 'held' | 'stopped'; dataSince?:number; queueTime?:QueueTime; draft: Draft | null; events: string[]; issues: { level: number; message: string; due: string }[] }
