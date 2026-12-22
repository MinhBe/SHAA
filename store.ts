import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { permits } from './policy.ts'
import type { Review, Snapshot, Draft } from './contracts.ts'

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

export class Store {
  private db: DatabaseSync
  constructor(path:string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA busy_timeout=2000;
      CREATE TABLE IF NOT EXISTS snapshots(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS revisions(id TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY(id, rev));
      CREATE TABLE IF NOT EXISTS intents(key TEXT PRIMARY KEY, fingerprint TEXT, id TEXT, rev INTEGER);`)
  }
  close() { this.db.close() }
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
      WHERE r.id=? AND (? IS NULL OR r.rev=?) ORDER BY rev DESC LIMIT 1`).get(id,revision??null,revision??null)
    if(!row) throw new RequestError('Review not found.',404)
    return {...JSON.parse(String(row.data)),snapshot:JSON.parse(String(row.snapshot))}
  }
  list():Pick<Review,'id'|'revision'|'state'|'requirement'>[] {
    return this.db.prepare(`SELECT id, rev AS revision, json_extract(data,'$.state') AS state,
      substr(json_extract(data,'$.requirement'),1,48) AS requirement FROM revisions r
      WHERE rev=(SELECT max(rev) FROM revisions WHERE id=r.id) ORDER BY r.rowid DESC`).all()
      .map(row=>({id:String(row.id),revision:Number(row.revision),state:row.state as Review['state'],requirement:String(row.requirement)}))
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
  create(key:string,hash:string,requirement:string,snapshot:Snapshot):Review {
    return this.once(key,hash,()=>{
      const id=randomUUID()
      this.db.prepare('INSERT INTO snapshots VALUES(?,?)').run(id,JSON.stringify(snapshot))
      return {id,revision:1,requirement:text(requirement),snapshot,state:'queued',draft:null,issues:[],
        events:[event(`Captured ${snapshot.files.length} files. Offline review queued.`)]}
    })
  }
  action(id:string,key:string,hash:string,command:Record<string,unknown>):Review {
    return this.once(key,hash,()=>{
      const current=this.get(id)
      if(current.revision!==command.revision) throw new RequestError('Revision changed. Reload first.',409)
      if(!permits(command.action,current.state)) throw new RequestError('Action unavailable for this state.',409)
      if(command.action==='issue') {
        const level=command.level
        if(typeof level!=='number'||![1,2,3,4].includes(level)) throw new RequestError('Invalid issue level.')
        current.issues.push({level,message:text(command.message),due:new Date(Date.now()+30*86400000).toISOString()})
        current.events.push(event('Issue recorded.'))
        return current
      }
      if(command.action==='stop') {
        current.state='stopped'; current.events.push(event('Stopped. Pending work invalidated.'))
        return current
      }
      if(command.action!=='update') throw new RequestError('Unknown action.')
      if(current.state==='queued') current.state='stopped'
      current.events.push(event('Superseded by a new goal.'))
      this.save(current)
      return {...current, revision:current.revision+1,requirement:text(command.requirement),state:'queued',draft:null,
        events:[event(`Goal updated from revision ${current.revision}. Snapshot retained; verification required.`)],issues:[]}
    })
  }
  recordStage(job:Review,stage:string):boolean {
    const result=this.db.prepare(`UPDATE revisions SET data=json_insert(data,'$.events[#]',?)
      WHERE id=? AND rev=? AND json_extract(data,'$.state')='queued'
      AND rev=(SELECT max(rev) FROM revisions WHERE id=?)`)
      .run(event(stage),job.id,job.revision,job.id)
    return result.changes===1
  }
  finish(job:Review,draft:Draft):boolean {
    return this.transaction(()=>{
      const current=this.get(job.id)
      if(current.revision!==job.revision || !permits('commit',current.state)) return false
      current.draft=draft; current.state='held'
      current.events.push(event('Offline draft held. Independent verification required.'))
      this.save(current)
      return true
    })
  }
}
