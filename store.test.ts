import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from './store.ts'
import { tester } from './test-client.ts'

const snapshot = { files: [{path:'a.py',text:'x=0'}], digest:'abc', excluded:[], partial:false }
const draft = { summary:'test', warning:'offline', outcome:'insufficient' as const, findings:[], calls:0,tokens:null }
test('recovered work replaces the old attempt even on the same revision',t=>{
  const db=new Store(':memory:')
  t.after(()=>db.close())
  const job=db.create('run','initial','Review',snapshot,tester,1,true)
  assert.equal(db.finish(job,draft),false)
  const first=db.claim(job.id,1)!
  assert.equal(first.attempt?.number,1)
  assert.equal(db.recordStage(first,'Started.'),true)
  const recovered=db.claim(job.id,1)!
  assert.equal(recovered.attempt?.number,2)
  assert.notEqual(recovered.attempt?.id,first.attempt?.id)
  assert.equal(db.recordStage(first,'Late event'),false)
  assert.equal(db.finish(first,draft),false)
  assert.equal(db.finish(recovered,draft),true)
  assert.equal(db.finish(recovered,draft),false)
  assert.equal(db.claim(job.id,1),null)
  const result=db.get(job.id)
  assert.ok(result.attempt?.finishedAt)
  assert.match(result.events.join('\n'),/Interrupted attempt 1/)
  assert.doesNotMatch(result.events.join('\n'),/Late event/)
  const update=db.action(job.id,'new','changed',{revision:1,action:'update',requirement:'New'},tester)
  assert.equal(update.attempt,undefined)
  assert.equal(db.claim(job.id,2)?.attempt?.number,1)
  const pending=db.create('pending','pending','Waiting',snapshot,tester,3,true)
  assert.equal(db.claim(pending.id,1),null)
})

test('a replaced revision and a stopped revision reject late worker results', t => {
  const db = new Store(':memory:')
  t.after(()=>db.close())
  const initial = db.create('key1','intent','original',snapshot,tester,1,true)
  const first=db.claim(initial.id,1)!
  db.action(first.id,'key2','change',{action:'update',revision:1,requirement:'updated'},tester)
  const next=db.claim(initial.id,2)!
  assert.equal(next.revision,2)
  assert.equal(db.finish(first,draft),false)
  assert.equal(db.recordStage(first,'Late event'),false)
  assert.equal(db.get(first.id,1).state,'stopped')
  db.action(first.id,'key3','cancel',{action:'stop',revision:2},tester)
  assert.equal(db.finish(next,draft),false)
  assert.equal(db.recordStage(next,'Late event'),false)
  assert.equal(db.get(first.id).draft,null)
  assert.equal('snapshot' in db.list()[0],false)
  assert.equal(db.create('key1','intent','original',snapshot,tester,1,true).id,first.id)
  assert.throws(()=>db.create('key1','other','original',snapshot,tester,1,true))
})
