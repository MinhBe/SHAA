import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Store } from './store.ts'
import { tester } from './test-client.ts'

const day=86_400_000
const snapshot={files:[{path:'sample.py',text:'x = 1'}],digest:'synthetic',excluded:[],partial:false}
const draft={findings:[],summary:'demo',warning:'SHALLOW_VERIFICATION',outcome:'insufficient' as const,calls:0,tokens:null}

test('visibility expires for all revisions at 30 days, independent of later issues and updates',t=>{
  const initial=Date.UTC(2026,0,1)
  let now=initial
  const db=new Store(':memory:',()=>now)
  t.after(()=>db.close())
  const first=db.create('key','one','Test',snapshot,tester,1,true)
  assert.equal(first.expiresAt,initial+30*day)
  now+=29*day
  db.action(first.id,'change','two',{action:'update',revision:1,requirement:'New goal'},tester)
  const next=db.claim(first.id,2)!
  const reported=db.action(first.id,'issue','three',{action:'issue',revision:2,level:1,message:'Recheck'},tester)
  assert.equal(Date.parse(reported.issues[0].due),now+30*day)
  assert.equal(next.expiresAt,first.expiresAt)
  now+=day-1
  assert.equal(db.list(tester).length,1)
  assert.equal(db.get(first.id,1).requirement,'Test')
  now++
  assert.deepEqual(db.list(tester),[])
  assert.deepEqual(db.list(),[])
  for(const rev of [1,2,undefined]) assert.throws(()=>db.get(first.id,rev),{status:404})
  assert.equal(db.recordStage(next,'late'),false)
  assert.equal(db.finish(next,draft),false)
  assert.throws(()=>db.create('key','one','Test',snapshot,tester,1,true),{status:404})
})
