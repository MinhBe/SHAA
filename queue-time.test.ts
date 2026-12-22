import assert from 'node:assert/strict'
import {test} from 'node:test'
import {capture} from './intake.ts'
import {Store} from './store.ts'
import {tester} from './test-client.ts'

const scope=capture({kind:'folder',files:[{path:'greeting.py',text:'greeting = "hello"'}]})

test('queue estimates count eligible backlog only and warn once strictly past the buffer',t=>{
  let now=Date.UTC(2026,11,22)
  const store=new Store(':memory:',()=>now)
  t.after(()=>store.close())
  const create=(key:string,level=1)=>store.create(key,key,'Review',scope,tester,level,true)
  const pending=create('pending',3)
  assert.equal(pending.queueTime,undefined)
  const active=create('active')
  assert.equal(active.queueTime?.estimateMs,900000)
  store.claim(active.id,1)
  const waiting=create('waiting')
  assert.deepEqual(waiting.queueTime,{since:now,backlogMs:1000,estimateMs:901000})
  now+=901000
  assert.equal(store.warnQueueDelays(),0)
  now++
  assert.equal(store.warnQueueDelays(),1)
  assert.equal(store.warnQueueDelays(),0)
  const delayed=store.activity(tester,waiting.id,1,waiting.events.length,10)
  assert.equal(delayed.warnedAt,now)
  assert.equal(delayed.startedAt,null)
  const claimed=store.claim(waiting.id,1)!
  assert.equal(store.activity(tester,waiting.id,1,0,10).startedAt,now)
  assert.equal(claimed.queueTime?.warnedAt,now)
  assert.equal(claimed.events.filter(line=>line.includes('Queue estimate exceeded')).length,1)
  assert.equal(store.get(active.id).queueTime?.warnedAt,undefined)
  const next=store.action(waiting.id,'update','update',{action:'update',revision:1,requirement:'Updated'},tester)
  assert.deepEqual(next.queueTime,{since:now,backlogMs:1000,estimateMs:901000})
})

test('approval starts a fresh clock and late dispatch records a warning between sweeps',t=>{
  let now=0
  const store=new Store(':memory:',()=>now)
  t.after(()=>store.close())
  const job=store.create('large','large','Review',scope,tester,4,false)
  now+=1800000
  const approved=store.action(job.id,'head','head',{action:'approve',revision:1},{id:'testing-head',department:'testing',manager:true})
  assert.equal(approved.queueTime?.since,now)
  now+=900001
  const claimed=store.claim(job.id,1)!
  assert.equal(claimed.queueTime?.warnedAt,now)
  assert.equal(claimed.state,'queued')
})
