import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import {setImmediate as flush} from 'node:timers/promises'

// Execute only our checked-in UI script against fake nodes, timers and transport.
// This exercises the controller, not browser layout, cookie behavior or rendering.
const app=readFileSync(new URL('./web/app.js',import.meta.url),'utf8')
class Element {
  hidden=false; checked=false; textContent=''; value=''; files=[]
  onsubmit?:(event:{preventDefault:()=>void})=>void
  onclick?:()=>Promise<void>
  onchange?:()=>void
  add(){} append(){} focus(){} replaceChildren(){} setAttribute(){} toggleAttribute(){} reset(){}
}
async function setup(failures:number,held?:{head:boolean; sealed:boolean; eligible:boolean}) {
  const nodes=new Map<string,Element>()
  const el=(name:string)=>{
    if(!nodes.has(name)) nodes.set(name,new Element())
    return nodes.get(name)!
  }
  const owner={id:'tester-1',department:'testing',manager:false}
  const actor=held?.head?{...owner,id:'testing-head',manager:true}:owner
  const record={id:'review-1',revision:1,state:held?'held':'pending',owner,requirement:'Example',issues:[],events:['Created'],snapshot:{files:[],excluded:[]},
    draft:held?{warning:'SHALLOW_VERIFICATION',findings:[]}:null,draftDigest:held?.sealed?'a'.repeat(64):undefined,canInspect:held?.eligible}
  const sent:Record<string,unknown>[]=[]
  const timers=new Map<number,{call:()=>Promise<void>;ms:number}>()
  let serial=0, reads=0, writes=0
  runInNewContext(app,{
    document:{getElementById:el,querySelector:el,createElement:()=>new Element(),addEventListener(){}},
    window:{addEventListener(){},location:{reload(){}},confirm:()=>true},
    Option:Element,TextDecoder,TextEncoder,AbortSignal,crypto,
    setTimeout(call:()=>Promise<void>,ms:number){timers.set(++serial,{call,ms});return serial},
    clearTimeout(id:number){timers.delete(id)},
    async fetch(url:string,options:RequestInit){
      const json=(data:unknown)=>({ok:true,status:200,json:async()=>data})
      if(url==='/api/session') return json({actor})
      assert.equal(new Headers(options.headers).get('x-shaa-operator'),actor.id)
      if(options.method==='POST') {writes++; sent.push(JSON.parse(String(options.body))); throw Error('unconfirmed mutation')}
      if(url==='/api/reviews') return json([record])
      if(url.includes('/events?')) {
        if(++reads<=failures) throw Error('temporary outage')
        return json({state:'queued',latest:1,events:[],issueCount:0})
      }
      return json({...record,state:reads>failures?'queued':record.state})
    }
  })
  await flush()
  el('history').value=record.id
  el('history').onchange!()
  await flush()
  assert.equal(el('title').textContent,held?'Held draft':'Waiting for run approval')
  async function tick(){
    const next=timers.entries().next().value
    assert.ok(next,'expected scheduled activity read')
    timers.delete(next[0]);await next[1].call();await flush()
    return next[1].ms
  }
  return {tick,timers,el,sent,counts:()=>({reads,writes})}
}

test('inspection needs a sealed draft, server permission and a non-owner manager',async()=>{
  for(const flags of [{head:true,sealed:false,eligible:true},{head:true,sealed:true,eligible:false},{head:false,sealed:true,eligible:true}]) {
    const ui=await setup(0,flags)
    assert.equal(ui.el('inspection-entry').hidden,true)
    if(!flags.sealed) assert.match(ui.el('draft-seal').textContent,/Unsealed/)
  }
})

test('explicit inspection retry preserves the exact intent key only for an unchanged decision',async()=>{
  const {el,sent}=await setup(0,{head:true,sealed:true,eligible:true})
  assert.equal(el('inspection-entry').hidden,false)
  const submit=async()=>{el('inspection').onsubmit!({preventDefault(){}});await flush()}
  el('inspection-note').value='  Check scope  '
  el('inspection-decision').value='needs_evidence'
  await submit()
  assert.equal(sent.length,0)
  el('inspection-confirm').checked=true
  await submit();await submit()
  assert.equal(sent.length,2)
  assert.equal(typeof sent[0].key,'string')
  assert.deepEqual(sent[0],{key:sent[0].key,action:'inspect',revision:1,decision:'needs_evidence',note:'Check scope',digest:'a'.repeat(64),confirmed:true})
  assert.deepEqual(sent[1],sent[0])
  el('inspection-decision').value='correction_required'
  await submit()
  assert.notEqual(sent[2].key,sent[0].key)
})

test('quiet activity read recovers after connection loss without resubmission',async()=>{
  const ui=await setup(1)
  assert.equal(await ui.tick(),5000)
  await ui.tick()
  assert.equal(ui.el('title').textContent,'Queued')
  assert.deepEqual(ui.counts(),{reads:2,writes:0})
})

test('repeated transient activity errors back off and stop after five retries',async()=>{
  const ui=await setup(99)
  for(const ms of [5000,2000,4000,8000,16000,30000]) assert.equal(await ui.tick(),ms)
  assert.equal(ui.timers.size,0)
  assert.match(ui.el('error').textContent,/Refresh history/)
})

test('leaving a review cancels retry; failed Stop is never retried automatically',async()=>{
  const ui=await setup(2)
  await ui.tick()
  assert.equal(ui.timers.size,1)
  await ui.el('new').onclick!()
  assert.equal(ui.timers.size,0)
  const writing=await setup(0)
  await writing.el('stop').onclick!();await flush()
  assert.equal(writing.timers.size,0)
  assert.deepEqual(writing.counts(),{reads:0,writes:1})
})
