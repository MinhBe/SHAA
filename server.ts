import { createServer, type IncomingMessage } from 'node:http'
import { readFile } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { capture } from './intake.ts'
import { review } from './workers.ts'
import { privateReport, publicStatus } from './report.ts'
import { Store, RequestError, text } from './store.ts'
import type { Review, Snapshot } from './contracts.ts'

const assets=new Map([['/','text/html'],['/index.html','text/html'],['/app.js','text/javascript'],['/style.css','text/css']])
async function body(req:IncomingMessage) {
  if(req.headers['content-type']?.split(';')[0] !== 'application/json') throw new RequestError('JSON required.',415)
  const data:Buffer[]=[]
  let size=0
  for await(const chunk of req.iterator({destroyOnReturn:false})) {
    size+=chunk.length
    if(size>6*1024*1024) throw new RequestError('Request exceeds 6 MiB.',413)
    data.push(chunk)
  }
  try {
    const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(data)))
    if(typeof value?.key==='string' && /^[a-zA-Z0-9_-]{8,128}$/.test(value.key)) return value
  } catch { /* Do not echo parser output or submitted content. */ }
  throw new RequestError('Expected JSON with a request key.')
}

export async function start(path:string,port=0) {
  const db=new Store(path)
  const queue=new Map<string,Pick<Review,'id'|'revision'>>()
  let active: {key:string; controller:AbortController; work:Promise<void>} | undefined
  let closing=false
  function dispatch(job:Pick<Review,'id'|'revision'|'state'>) {
    const key=`${job.id}/${job.revision}`
    if(job.state!=='queued' || active?.key===key || closing) return
    queue.set(key,{id:job.id,revision:job.revision})
    pump()
  }
  function pump() {
    if(active || closing) return
    const entry=queue.entries().next().value
    if(!entry) return
    const [key,ref]=entry
    queue.delete(key)
    const job=db.get(ref.id,ref.revision)
    if(job.state!=='queued') { setImmediate(pump); return }
    const controller=new AbortController()
    const work=review(job.snapshot,job.requirement,controller.signal,stage=>{
      if(!db.recordStage(job,stage)) controller.abort()
      controller.signal.throwIfAborted()
    }).then(draft=>{
      if(!controller.signal.aborted) db.finish(job,draft)
    }).catch(()=>{
      if(!controller.signal.aborted) db.finish(job,{summary:'Offline review interrupted.',findings:[],
        outcome:'insufficient',warning:'SHALLOW_VERIFICATION: review unavailable',calls:0,tokens:null})
    }).finally(()=>{active=undefined; setImmediate(pump)})
    active={key,controller,work}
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
      const match=/^\/api\/reviews(?:\/([a-f0-9-]{36})(?:\/(\d{1,9})(?:\/(report|status))?)?)?$/.exec(route)
      if(!match) throw new RequestError('Not found.',404)
      const [,id,rev,download]=match
      if(download && req.method==='GET') {
        const saved=db.get(id,Number(rev))
        if(download==='report' && !saved.draft) throw new RequestError('Draft not available.',409)
        const content=download==='report'?privateReport(saved):publicStatus(saved)
        res.setHeader('Content-Type','text/plain; charset=utf-8')
        res.setHeader('Content-Disposition',`attachment; filename="${download}-${id}-v${rev}.${download==='report'?'txt':'md'}"`)
        res.end(content); return
      }
      if(req.method==='GET') {
        res.end(JSON.stringify(id?db.get(id,rev?Number(rev):undefined):db.list())); return
      }
      if(req.method!=='POST'||rev) throw new RequestError('Method not allowed.',405)
      const command=await body(req)
      const hash=createHash('sha256').update(JSON.stringify([route,command])).digest('hex')
      let result:Review
      if(id) {
        result=db.action(id,command.key,hash,command)
        if(command.action==='stop'||command.action==='update') {
          const key=`${id}/${command.revision}`
          queue.delete(key)
          if(active?.key===key) active.controller.abort()
        }
      } else {
        const requirement=text(command.requirement)
        let snapshot:Snapshot
        try { snapshot=capture(command.input) }
        catch { throw new RequestError('Invalid or unsupported input. Check paths, size and format.') }
        result=db.create(command.key,hash,requirement,snapshot)
      }
      res.end(JSON.stringify(result)); dispatch(result)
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
  for(const job of db.list().reverse()) dispatch(job)
  return {url, async close(){
    await new Promise<void>(resolve=>server.close(()=>resolve()))
    closing=true
    active?.controller.abort()
    await active?.work; db.close()
  }}
}

if(import.meta.main) {
  mkdirSync(new URL('./.local/',import.meta.url),{recursive:true})
  const {fileURLToPath}=await import('node:url')
  const app=await start(fileURLToPath(new URL('./.local/reviews.sqlite',import.meta.url)),18631)
  console.log(`SHAA · synthetic offline pilot · ${app.url}`)
}
