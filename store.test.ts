import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from './store.ts'
import { tester } from './test-client.ts'

const snapshot = { files: [{path:'a.py',text:'x=0'}], digest:'abc', excluded:[], partial:false }
const draft = { summary:'test', warning:'offline', outcome:'insufficient' as const, findings:[], calls:0,tokens:null }
test('a replaced revision and a stopped revision reject late worker results', t => {
  const db = new Store(':memory:')
  t.after(()=>db.close())
  const first = db.create('key1','intent','original',snapshot,tester,1,true)
  const next = db.action(first.id,'key2','change',{action:'update',revision:1,requirement:'updated'},tester)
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
