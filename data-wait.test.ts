import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Store} from './store.ts'
import {tester} from './test-client.ts'
import {capture} from './intake.ts'
import {publicStatus} from './report.ts'

const excluded=capture({kind:'folder',files:[{path:'readme.txt',text:'No reviewable source'}]})
const manager={id:'testing-head',department:'testing',manager:true} as const

test('five minutes of missing source stops the cycle without running a worker',t=>{
  let now=Date.UTC(2026,11,22)
  const db=new Store(':memory:',()=>now)
  t.after(()=>db.close())
  const job=db.create('one','one','Check',excluded,tester,1,true)
  assert.equal(job.state,'waiting')
  assert.equal(publicStatus(job),'PENDING | INPUT_REQUIRED')
  assert.equal(db.claim(job.id,1),null)
  assert.deepEqual(db.queued(),[])
  now+=299999
  assert.equal(db.expireDataWaits(),0)
  assert.equal(db.get(job.id).state,'waiting')
  now++
  assert.equal(db.expireDataWaits(),1)
  const stopped=db.get(job.id)
  assert.equal(stopped.state,'stopped')
  assert.equal(stopped.draft,null)
  assert.equal(stopped.attempt,undefined)
  assert.match(stopped.events.at(-1)!,/No reviewable source/)
  assert.equal(db.expireDataWaits(),0)
})

test('approval wait never counts toward missing input time, and stop cancels expiry',t=>{
  let now=Date.UTC(2026,11,22)
  const db=new Store(':memory:',()=>now)
  t.after(()=>db.close())
  const job=db.create('two','two','Check',excluded,tester,3,true)
  now+=900000
  assert.equal(db.expireDataWaits(),0)
  assert.equal(db.get(job.id).state,'pending')
  const approved=db.action(job.id,'approve','approve',{action:'approve',revision:1},manager)
  assert.equal(approved.state,'waiting')
  assert.equal(approved.dataSince,now)
  assert.equal(db.expireDataWaits(),0)
  db.action(job.id,'stop','stop',{action:'stop',revision:1},tester)
  now+=300000
  assert.equal(db.expireDataWaits(),0)
  assert.equal(db.get(job.id).state,'stopped')
})
