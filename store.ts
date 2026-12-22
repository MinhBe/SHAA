import { DatabaseSync } from 'node:sqlite'
import { randomUUID, createHash } from 'node:crypto'
import { privateReport } from './report.ts'
import { permits, canRead, canApprove, dataWait, queueWait } from './policy.ts'
import type { Actor } from './auth.ts'
import type { Review, Snapshot, Draft, AttemptFailure } from './contracts.ts'

export class RequestError extends Error {
  status: number
  constructor(message:string, status=400) { super(message); this.status=status }
}
export function text(value:unknown):string {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096)
    throw new RequestError('Enter 1–4096 characters.')
  return value.trim()
}
function event(message:string) { return `${new Date().toISOString()} · ${message}` }
function digest(body:string) { return createHash('sha256').update(body,'utf8').digest('hex') }

export function canInspect(actor:Actor,job:Review) {
  return job.state==='held' && !!job.draftDigest && !!job.draft?.version && !!job.owner &&
    actor.manager && actor.id!==job.owner.id && canRead(actor,job.owner)
}

function warnIfLate(job:Review,now:number) {
  const timing=job.queueTime
  if(!timing || job.attempt || timing.warnedAt!==undefined || !queueWait(now,timing.since,timing.backlogMs).slipped) return false
  timing.warnedAt=now
  job.events.push(event('Queue estimate exceeded. Work remains eligible for dispatch.'))
  return true
}

export class Store {
  private db: DatabaseSync
  private now:()=>number
  constructor(path:string,now:()=>number=Date.now) {
    this.now=now
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA busy_timeout=2000;
      CREATE TABLE IF NOT EXISTS snapshots(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS drafts(id TEXT,rev INTEGER,body TEXT NOT NULL,PRIMARY KEY(id,rev));
      CREATE TABLE IF NOT EXISTS revisions(id TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY(id, rev));
      CREATE INDEX IF NOT EXISTS queued_revisions ON revisions(json_extract(data,'$.expiresAt')) WHERE json_extract(data,'$.state')='queued';
      CREATE INDEX IF NOT EXISTS waiting_revisions ON revisions(id,rev) WHERE json_extract(data,'$.state')='waiting';
      CREATE TABLE IF NOT EXISTS intents(key TEXT PRIMARY KEY, fingerprint TEXT, id TEXT, rev INTEGER);`)
  }
  close() { this.db.close() }
  private initialState(snapshot:Snapshot,approved:boolean):Pick<Review,'state'|'dataSince'|'queueTime'> {
    const since=this.now()
    if(!approved) return {state:'pending',dataSince:undefined,queueTime:undefined}
    if(!snapshot.files.length) return {state:'waiting',dataSince:since,queueTime:undefined}
    const row=this.db.prepare(`SELECT count(*) AS n FROM revisions WHERE json_extract(data,'$.state')='queued'
      AND json_extract(data,'$.expiresAt')>? AND json_extract(data,'$.approvedBy') IS NOT NULL`).get(since)!
    // Single offline slot: budget one second per outstanding review, not an observed SLA.
    const backlogMs=Number(row.n)*1000
    const {estimateMs}=queueWait(since,since,backlogMs)
    return {state:'queued',dataSince:undefined,queueTime:{since,backlogMs,estimateMs}}
  }
  warnQueueDelays() {
    const now=this.now()
    const due=this.db.prepare(`SELECT id,rev FROM revisions WHERE json_extract(data,'$.state')='queued'
      AND json_extract(data,'$.expiresAt')>? AND json_extract(data,'$.attempt') IS NULL
      AND json_extract(data,'$.queueTime.warnedAt') IS NULL
      AND json_extract(data,'$.queueTime.since')+json_extract(data,'$.queueTime.estimateMs')<?`).all(now,now)
    let count=0
    for(const row of due) this.transaction(()=>{
      const job=this.get(String(row.id))
      if(job.revision===row.rev && job.state==='queued' && warnIfLate(job,now)) {
        this.save(job); count++
      }
    })
    return count
  }
  private transaction<T>(fn:()=>T):T {
    this.db.exec('BEGIN IMMEDIATE')
    try { const result=fn(); this.db.exec('COMMIT'); return result }
    catch(e) { this.db.exec('ROLLBACK'); throw e }
  }
  private save(review:Review) {
    const {snapshot, ...record}=review
    this.db.prepare('INSERT OR REPLACE INTO revisions VALUES(?,?,?)').run(review.id,review.revision,JSON.stringify(record))
  }
  get(id:string, revision?:number):Review {
    const row=this.db.prepare(`SELECT r.data,s.data AS snapshot FROM revisions r JOIN snapshots s ON s.id=r.id
      WHERE r.id=? AND (? IS NULL OR r.rev=?) AND json_extract(r.data,'$.expiresAt')>?
      ORDER BY rev DESC LIMIT 1`).get(id,revision??null,revision??null,this.now())
    if(!row) throw new RequestError('Review not found.',404)
    return {...JSON.parse(String(row.data)),snapshot:JSON.parse(String(row.snapshot))}
  }
  list(actor?:Actor):Pick<Review,'id'|'revision'|'state'|'requirement'>[] {
    return this.db.prepare(`SELECT id, rev AS revision, json_extract(data,'$.state') AS state, json_extract(data,'$.owner') AS owner,
      substr(json_extract(data,'$.requirement'),1,48) AS requirement FROM revisions r
      WHERE rev=(SELECT max(rev) FROM revisions WHERE id=r.id) AND json_extract(data,'$.expiresAt')>?
      ORDER BY r.rowid DESC`).all(this.now())
      .filter(row=>row.owner && (!actor || canRead(actor,JSON.parse(String(row.owner)))))
      .map(row=>({id:String(row.id),revision:Number(row.revision),state:row.state as Review['state'],requirement:String(row.requirement)}))
  }
  isLatest(record:Review):boolean {
    return this.db.prepare('SELECT max(rev) AS rev FROM revisions WHERE id=?').get(record.id)?.rev===record.revision
  }
  reportBytes(job:Review):string {
    if(!job.draft || !job.expiresAt || job.expiresAt<=this.now()) throw new RequestError('Draft unavailable.',409)
    const saved=this.db.prepare('SELECT body FROM drafts WHERE id=? AND rev=?').get(job.id,job.revision)
    if(!job.draftDigest && !saved) return privateReport(job) // Legacy, never eligible for inspection.
    if(typeof saved?.body!=='string' || digest(saved.body)!==job.draftDigest) {
      throw new RequestError('Draft integrity check failed. Review remains held.',409)
    }
    return saved.body
  }
  activity(actor:Actor,id:string,revision:number,after:number,limit:number) {
    const row=this.db.prepare(`SELECT json_extract(data,'$.owner') AS owner,
      json_extract(data,'$.queueTime.warnedAt') AS warnedAt, json_extract(data,'$.attempt.startedAt') AS startedAt,
      json_extract(data,'$.state') AS state,json_array_length(data,'$.events') AS total,
      json_array_length(data,'$.issues') AS issueCount,(SELECT max(rev) FROM revisions WHERE id=r.id) AS latest
      FROM revisions r WHERE id=? AND rev=? AND json_extract(data,'$.expiresAt')>?`).get(id,revision,this.now())
    if(!row?.owner || !canRead(actor,JSON.parse(String(row.owner)))) throw new RequestError('Review not found.',404)
    if(after>Number(row.total)) throw new RequestError('Activity position changed. Refresh history.',409)
    // The event array is append-only within each revision; the one-based index
    // stays stable across restarts. Do not load source files when polling.
    const events=this.db.prepare(`SELECT e.key+1 AS sequence,e.value AS text
      FROM revisions r,json_each(r.data,'$.events') e
      WHERE r.id=? AND r.rev=? AND e.key>=? ORDER BY e.key LIMIT ?`)
      .all(id,revision,after,limit)
    return {revision,latest:row.latest,state:row.state,issueCount:row.issueCount,events,more:after+events.length<Number(row.total),
      warnedAt:row.warnedAt,startedAt:row.startedAt}
  }
  expireDataWaits():number {
    const now=this.now()
    const waiting=this.db.prepare(`SELECT id,rev,json_extract(data,'$.dataSince') AS since FROM revisions
      WHERE json_extract(data,'$.state')='waiting' AND json_extract(data,'$.expiresAt')>?`).all(now)
    let stopped=0
    for(const row of waiting) {
      if(!dataWait(now,Number(row.since),['data']).expired) continue
      this.transaction(()=>{
        const job=this.get(String(row.id))
        if(job.revision!==row.rev || job.state!=='waiting' || job.snapshot.files.length || job.dataSince!==row.since) return
        job.state='stopped'
        job.events.push(event('No reviewable source after five minutes. Start a new review with Python or C files.'))
        this.save(job)
        stopped++
      })
    }
    return stopped
  }
  queued() {
    return this.db.prepare(`SELECT id,rev,json_extract(data,'$.owner.id') AS requester FROM revisions r
      WHERE rev=(SELECT max(rev) FROM revisions WHERE id=r.id)
      AND json_extract(data,'$.expiresAt')>? AND json_extract(data,'$.state')='queued'
      AND json_extract(data,'$.owner.id') IS NOT NULL AND json_extract(data,'$.approvedBy') IS NOT NULL
      ORDER BY r.rowid`).all(this.now()).map(row=>({id:String(row.id),revision:Number(row.rev),requester:String(row.requester)}))
  }
  private once(key:string, hash:string, apply:()=>Review):Review {
    return this.transaction(()=>{
      const prior=this.db.prepare('SELECT * FROM intents WHERE key=?').get(key)
      if(prior) {
        if(prior.fingerprint!==hash) throw new RequestError('This request key has already been used.',409)
        return this.get(String(prior.id), Number(prior.rev))
      }
      const result=apply()
      this.save(result)
      this.db.prepare('INSERT INTO intents VALUES(?,?,?,?)').run(key,hash,result.id,result.revision)
      return result
    })
  }
  create(key:string,hash:string,requirement:string,snapshot:Snapshot,actor:Actor,level:number,small:boolean):Review {
    if(![1,2,3,4].includes(level)||typeof small!=='boolean') throw new RequestError('Choose a level and task size.')
    const owner={id:actor.id,department:actor.department}
    const approved=canApprove(actor,owner,level,small)
    return this.once(key,hash,()=>{
      const id=randomUUID()
      this.db.prepare('INSERT INTO snapshots VALUES(?,?)').run(id,JSON.stringify(snapshot))
      return {id,revision:1,requirement:text(requirement),snapshot,owner,level,small,approvedBy:approved?actor.id:undefined,
        ...this.initialState(snapshot,approved),draft:null,issues:[],expiresAt:this.now()+30*86400000,
        events:[event(`Captured ${snapshot.files.length} files. ${approved?'Run approved by requester.':'Waiting for run approval.'}`)]}
    })
  }
  action(id:string,key:string,hash:string,command:Record<string,unknown>,actor:Actor):Review {
    return this.once(key,hash,()=>{
      const current=this.get(id)
      if(!current.owner || !canRead(actor,current.owner)) throw new RequestError('Review not found.',404)
      if(current.revision!==command.revision) throw new RequestError('Revision changed. Reload first.',409)
      if(command.action==='inspect') {
        if(current.state!=='held') throw new RequestError('Only held drafts can be inspected.',409)
        if(!canInspect(actor,current)) throw new RequestError('Independent department inspection required.',403)
        if(command.digest!==current.draftDigest) throw new RequestError('Draft changed. Reload first.',409)
        const decision=command.decision
        if(command.confirmed!==true || (decision!=='needs_evidence' && decision!=='correction_required'))
          throw new RequestError('Confirm inspection and select a follow-up.')
        this.reportBytes(current)
        current.inspections??=[]
        current.inspections.push({actorId:actor.id,digest:current.draftDigest!,decision,note:text(command.note),at:new Date(this.now()).toISOString()})
        current.events.push(event(`Inspection recorded by ${actor.id}: ${decision}. Draft remains held.`))
        return current
      }
      if(command.action==='approve' && current.state==='pending') {
        if(!canApprove(actor,current.owner,current.level!,current.small!)) throw new RequestError('A separate department head must approve this run.',403)
        current.approvedBy=actor.id
        Object.assign(current,this.initialState(current.snapshot,true))
        current.events.push(event(`Run approved by ${actor.id}.`))
        return current
      }
      if(!permits(command.action,current.state)) throw new RequestError('Action unavailable for this state.',409)
      if(command.action==='issue') {
        const level=command.level
        if(typeof level!=='number'||![1,2,3,4].includes(level)) throw new RequestError('Invalid issue level.')
        current.issues.push({level,message:text(command.message),due:new Date(this.now()+30*86400000).toISOString()})
        current.events.push(event('Issue recorded.'))
        return current
      }
      if(command.action==='stop') {
        if(current.attempt && current.state==='queued') Object.assign(current.attempt,{finishedAt:this.now(),outcome:'cancelled'})
        current.state='stopped'; current.events.push(event('Stopped. Pending work invalidated.'))
        return current
      }
      if(command.action!=='update') throw new RequestError('Unknown action.')
      if(current.owner.id!==actor.id) throw new RequestError('Only the requester may update the goal.',403)
      if(current.attempt && current.state==='queued') Object.assign(current.attempt,{finishedAt:this.now(),outcome:'cancelled'})
      if(current.state==='queued'||current.state==='pending'||current.state==='waiting') current.state='stopped'
      current.events.push(event('Superseded by a new goal.'))
      this.save(current)
      const approved=canApprove(actor,current.owner,current.level!,current.small!)
      return {...current, revision:current.revision+1,requirement:text(command.requirement),...this.initialState(current.snapshot,approved),approvedBy:approved?actor.id:undefined,draft:null,
        attempt:undefined,draftDigest:undefined,inspections:[],events:[event(`Goal updated from revision ${current.revision}. Snapshot retained; verification required.`)],issues:[]}
    })
  }
  claim(id:string,revision:number):Review|null {
    return this.transaction(()=>{
      let job:Review
      try {job=this.get(id)} catch(error) {
        if(error instanceof RequestError && error.status===404) return null
        throw error
      }
      if(job.revision!==revision || job.state!=='queued' || !job.approvedBy || !job.owner) return null
      const previous=job.attempt
      warnIfLate(job,this.now())
      if(previous) job.events.push(event(`Interrupted attempt ${previous.number} (${previous.id}) replaced. Offline checks restart.`))
      job.attempt={id:randomUUID(),number:(previous?.number??0)+1,startedAt:this.now()}
      job.events.push(event(`Offline attempt ${job.attempt.number} claimed.`))
      this.save(job)
      return job
    })
  }
  recordStage(job:Review,stage:string):boolean {
    if(!job.attempt) return false
    const result=this.db.prepare(`UPDATE revisions SET data=json_insert(data,'$.events[#]',?)
      WHERE id=? AND rev=? AND json_extract(data,'$.state')='queued'
      AND rev=(SELECT max(rev) FROM revisions WHERE id=?) AND json_extract(data,'$.expiresAt')>?
      AND json_extract(data,'$.attempt.id')=?`)
      .run(event(stage),job.id,job.revision,job.id,this.now(),job.attempt.id)
    return result.changes===1
  }
  finish(job:Review,draft:Draft):boolean {
    return this.settle(job,{draft})
  }
  fail(job:Review,reason:AttemptFailure):boolean {
    return this.settle(job,{reason})
  }
  private settle(job:Review,result:{draft:Draft}|{reason:AttemptFailure}):boolean {
    return this.transaction(()=>{
      let current:Review
      try { current=this.get(job.id) }
      catch(error) {
        if(error instanceof RequestError && error.status===404) return false
        throw error
      }
      if(current.revision!==job.revision || !permits('commit',current.state)) return false
      if(!current.attempt || current.attempt.id!==job.attempt?.id) return false
      current.attempt.finishedAt=this.now()
      if('reason' in result) {
        current.attempt.outcome=result.reason
        current.state='stopped'
        current.events.push(event(result.reason==='worker_failed'
          ? 'Offline worker failed. No draft produced. Start a new review after investigation.'
          : 'Storage failed. No draft committed. Check local storage before retrying.'))
        this.save(current)
        return true
      }
      current.attempt.outcome='completed'
      current.draft=result.draft; current.state='held'
      current.events.push(event('Offline draft held. Independent verification required.'))
      const body=privateReport(current)
      current.draftDigest=digest(body)
      this.db.prepare('INSERT INTO drafts(id,rev,body) VALUES(?,?,?)').run(current.id,current.revision,body)
      this.save(current)
      return true
    })
  }
}
