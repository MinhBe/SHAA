export type Source = { path: string; text: string }
export type Input = { kind: 'folder' | 'zip' | 'git' | 'diff'; files?: Source[]; archive?: string; patch?: string; commit?: string }
export type Snapshot = { files: Source[]; excluded: string[]; digest: string; partial: boolean }
export type Finding = { path: string; line: number; quote: string; message: string }
export type Draft = { findings: Finding[]; summary: string; warning: string; outcome: 'insufficient' | 'defect'; calls: number; tokens: number | null }
export type Review = { id: string; revision: number; requirement: string; snapshot: Snapshot; state: 'queued' | 'held' | 'stopped'; draft: Draft | null; events: string[]; issues: { level: number; message: string; due: string }[] }
