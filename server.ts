import { createServer, type IncomingMessage } from 'node:http'
import { readFile } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { capture } from './intake.ts'
import { review } from './workers.ts'
import { publicStatus } from './report.ts'
import { Store, RequestError, text, canInspect } from './store.ts'
import { Sessions } from './auth.ts'
import { FairQueue } from './fair-queue.ts'
import { canApprove, canRead } from './policy.ts'
import type { Review, Snapshot, AttemptFailure } from './contracts.ts'

const assets=new Map([['/','text/html'],['/index.html','text/html'],['/app.js','text/javascript'],['/style.css','text/css']])
async function body(req:IncomingMessage,login=false) {
  if(req.headers['content-type']?.split(';')[0] !== 'application/json') throw new RequestError('JSON required.',415)
  const data:Buffer[]=[]
  let size=0
  for await(const chunk of req.iterator({destroyOnReturn:false})) {
    size+=chunk.length
    if(size>(login?1024:6*1024*1024)) throw new RequestError('Request too large.',413)
    data.push(chunk)
  }
  try {
    const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(data)))
    if(login ? typeof value?.code==='string' : typeof value?.key==='string' && /^[a-zA-Z0-9_-]{8,128}$/.test(value.key)) return value
  } catch { /* Do not echo parser output or submitted content. */ }
  throw new RequestError(login?'Expected JSON with an operator code.':'Expected JSON with a request key.')
}

export async function start(path:string,port=0,runner:typeof review=review) {
  const db=new Store(path)
  const sessions=new Sessions()
  // One trusted loopback host. Never use forwarded addresses or retain submitted codes.
  const loginFailures:number[]=[]
  const queue=new FairQueue<Pick<Review,'id'|'revision'>>()
  let active: {key:string; controller:AbortController; work:Promise<void>} | undefined
  let closing=false
  function enqueue(job:Pick<Review,'id'|'revision'>,requester:string) {
    const key=`${job.id}/${job.revision}`
    if(active?.key===key || closing) return
    queue.enqueue(key,requester,{id:job.id,revision:job.revision})
  }
  function pump() {
    if(active || closing) return
    const entry=queue.take()
    if(!entry) return
    const {key,value:ref}=entry
    let job:Review|null
    try {job=db.claim(ref.id,ref.revision)} catch {
      console.warn('Could not claim queued work. Check storage and restart to recover.')
      setImmediate(pump); return
    }
    if(!job) { setImmediate(pump); return }
    const controller=new AbortController()
    const work=execute(job,controller).finally(()=>{active=undefined; setImmediate(pump)})
    active={key,controller,work}
  }
  async function execute(job:Review,controller:AbortController) {
    const {signal}=controller
    let reason:AttemptFailure='worker_failed'
    try {
      const draft=await runner(job.snapshot,job.requirement,signal,stage=>{
        signal.throwIfAborted()
        reason='storage_failed'
        if(!db.recordStage(job,stage)) controller.abort()
        signal.throwIfAborted()
        reason='worker_failed'
      })
      signal.throwIfAborted()
      reason='storage_failed'
      db.finish(job,draft)
    } catch {
      if(signal.aborted) return
      try { db.fail(job,reason) }
      catch { console.warn('Could not record interrupted work. Check storage and restart to recover.') }
    }
  }
  let url=''
  const server=createServer({requestTimeout:15000},async(req,res)=>{
    const route=req.url??''
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'")
    res.setHeader('Content-Type','application/json; charset=utf-8')
    try {
      if('http://'+req.headers.host!==url || (req.headers.origin!==undefined && req.headers.origin!==url)
          || req.headers['sec-fetch-site']==='cross-site') throw new RequestError('Local access only.',403)
      const type=assets.get(route)
      if(req.method==='GET' && type) {
        const file=await readFile(new URL('./web'+(route==='/'?'/index.html':route),import.meta.url))
        res.setHeader('Content-Type',type+'; charset=utf-8'); res.end(file); return
      }
      const token=req.headers.cookie?.match(/(?:^|;\s*)shaa=([a-f0-9]{64})(?:;|$)/)?.[1]??''
      const actor=sessions.resolve(token)
      if(route==='/api/session') {
        const flags='HttpOnly; SameSite=Strict; Path=/api'
        if(req.method==='GET') { res.end(JSON.stringify({actor})); return }
        if(req.method==='DELETE') {
          sessions.logout(token)
          res.setHeader('Set-Cookie',`shaa=; Max-Age=0; ${flags}`)
          res.end(JSON.stringify({actor:null})); return
        }
        if(req.method!=='POST') throw new RequestError('Method not allowed.',405)
        const {code}=await body(req,true)
        const now=Date.now()
        while(loginFailures.length && loginFailures[0]<=now) loginFailures.shift()
        if(loginFailures.length>=12) {
          const seconds=Math.ceil((loginFailures[0]-now)/1000)
          res.setHeader('Retry-After',String(seconds))
          throw new RequestError(`Too many unsuccessful logins. Try again in ${seconds} seconds.`,429)
        }
        const next=sessions.login(code)
        if(!next) {
          loginFailures.push(now+60_000)
          throw new RequestError('Invalid operator code.',401)
        }
        sessions.logout(token)
        res.setHeader('Set-Cookie',`shaa=${next}; ${flags}`)
        res.end(JSON.stringify({actor:sessions.resolve(next)})); return
      }
      if(!actor) throw new RequestError('Sign in first.',401)
      // A shared browser cookie may now belong to another operator. This optional
      // assertion can only restrict a session, never grant a different identity.
      const expected=req.headers['x-shaa-operator']
      if(expected!==undefined && expected!==actor.id) throw new RequestError('Operator changed. Reload the workspace.',401)
      const activity=/^\/api\/reviews\/([a-f0-9-]{36})\/([1-9]\d{0,8})\/events(?:\?(.*))?$/.exec(route)
      if(activity) {
        if(req.method!=='GET') throw new RequestError('Method not allowed.',405)
        const params=new URLSearchParams(activity[3])
        const after=params.get('after')??'0',limit=params.get('limit')??'50'
        if([...params.keys()].some(k=>!['after','limit'].includes(k)||params.getAll(k).length!==1)
          || !/^(0|[1-9]\d{0,8})$/.test(after) || !/^([1-9]\d?|100)$/.test(limit))
          throw new RequestError('Invalid activity position or page size.')
        res.end(JSON.stringify(db.activity(actor,activity[1],Number(activity[2]),Number(after),Number(limit))))
        return
      }
      const view=(record:Review)=>{
        if(!record.owner || !canRead(actor,record.owner)) throw new RequestError('Review not found.',404)
        const latest=db.isLatest(record)
        return {...record,inspections:record.inspections??[],
          canInspect:latest && canInspect(actor,record),
          canUpdate:latest && record.state!=='stopped' && record.owner.id===actor.id,
          canApprove:record.state==='pending' && canApprove(actor,record.owner,record.level!,record.small!)}
      }
      const match=/^\/api\/reviews(?:\/([a-f0-9-]{36})(?:\/(\d{1,9})(?:\/(report|status))?)?)?$/.exec(route)
      if(!match) throw new RequestError('Not found.',404)
      const [,id,rev,download]=match
      if(download && req.method==='GET') {
        const saved=view(db.get(id,Number(rev)))
        if(download==='report' && !saved.draft) throw new RequestError('Draft not available.',409)
        const content=download==='report'?db.reportBytes(saved):publicStatus(saved)
        res.setHeader('Content-Type','text/plain; charset=utf-8')
        res.setHeader('Content-Disposition',`attachment; filename="${download}-${id}-v${rev}.${download==='report'?'txt':'md'}"`)
        res.end(content); return
      }
      if(req.method==='GET') {
        res.end(JSON.stringify(id?view(db.get(id,rev?Number(rev):undefined)):db.list(actor))); return
      }
      if(req.method!=='POST'||rev) throw new RequestError('Method not allowed.',405)
      const command=await body(req)
      if(!sessions.resolve(token)) throw new RequestError('Sign in first.',401)
      const key=`${actor.id}:${command.key}`
      const hash=createHash('sha256').update(JSON.stringify([route,command])).digest('hex')
      let result:Review
      if(id) {
        result=db.action(id,key,hash,command,actor)
        if(command.action==='stop'||command.action==='update') {
          const key=`${id}/${command.revision}`
          queue.remove(key)
          if(active?.key===key) active.controller.abort()
        }
      } else {
        const requirement=text(command.requirement)
        let snapshot:Snapshot
        try { snapshot=capture(command.input) }
        catch { throw new RequestError('Invalid or unsupported input. Check paths, size and format.') }
        result=db.create(key,hash,requirement,snapshot,actor,command.level,command.small)
      }
      res.end(JSON.stringify(view(result)))
      if(result.state==='queued' && result.owner && result.approvedBy) {
        enqueue(result,result.owner.id)
        pump()
      }
    } catch(e) {
      res.statusCode=e instanceof RequestError?e.status:500
      res.end(JSON.stringify({error:e instanceof RequestError?e.message:'Local request failed.'}))
    }
  })
  server.listen(port,'127.0.0.1')
  try { await once(server,'listening') } catch(e) { db.close(); throw e }
  const address=server.address()
  if(!address || typeof address==='string') throw new Error('Invalid bind address')
  url=`http://127.0.0.1:${address.port}`
  db.expireDataWaits()
  const sweep=setInterval(()=>{
    try { db.expireDataWaits(); db.warnQueueDelays() }
    catch { console.warn('Wait sweep failed. Will recheck on the next interval.') }
  },1000)
  sweep.unref()
  for(const job of db.queued()) enqueue(job,job.requester)
  pump()
  return {url,codes:sessions.codes(), async close(){
    clearInterval(sweep)
    closing=true
    active?.controller.abort()
    await new Promise<void>(resolve=>server.close(()=>resolve()))
    await active?.work; db.close()
  }}
}

if(import.meta.main) {
  mkdirSync(new URL('./.local/',import.meta.url),{recursive:true})
  const {fileURLToPath}=await import('node:url')
  const app=await start(fileURLToPath(new URL('./.local/reviews.sqlite',import.meta.url)),18631)
  console.log(`SHAA · synthetic offline pilot · ${app.url}`)
  if(process.stdout.isTTY) console.table(app.codes)
  else console.log('Operator codes hidden. Start in an interactive terminal to sign in.')
}
