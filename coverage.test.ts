import {test} from 'node:test'
import assert from 'node:assert/strict'
import {capture} from './intake.ts'
import {offlineReview,review} from './workers.ts'
import {privateReport} from './report.ts'
import {Store} from './store.ts'
import {tester} from './test-client.ts'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import type {Snapshot} from './contracts.ts'

async function report(snapshot:Snapshot) {
  const requirement='Check the supplied example.'
  const draft=await review(snapshot,requirement,new AbortController().signal)
  return privateReport({snapshot,requirement,draft,id:'synthetic',revision:1,state:'held',events:[],issues:[]})
}

test('offline coverage excludes trailing newline sentinels and handles empty files',async()=>{
  const text=await report(capture({kind:'folder',files:[{path:'greet.py',text:'x = 1\r\ny = 2\r\n'},{path:'empty.c',text:''}]}))
  assert.match(text,/"greet.py"; rule-scanned: 1-2; unread: none/)
  assert.match(text,/"empty.c"; rule-scanned: none; unread: none/)
  assert.match(text,/not evidence of requirement compliance/)
})

test('report distinguishes skipped files and unread tails after the candidate limit',async()=>{
  const text=await report(capture({kind:'folder',files:[{path:'a.py',text:'x = 1  \n'.repeat(259)},{path:'b.c',text:'int a;\n'}]}))
  assert.match(text,/"a.py"; rule-scanned: 1-256; unread: 257-259/)
  assert.match(text,/"b.c"; rule-scanned: none; unread: 1-1/)
  assert.match(text,/Finding limit reached/)
})

test('a changed scan cursor requires a corrected draft and recheck',async()=>{
  const run=offlineReview({report(draft,version){
    if(version===1) draft.scanned![0].through=100
    return draft
  }})
  const snapshot=capture({kind:'folder',files:[{path:'a.py',text:'x = 1\n'}]})
  const draft=await run(snapshot,'Example',new AbortController().signal)
  assert.equal(draft.version,2)
  assert.deepEqual(draft.scanned,[{path:'a.py',through:1}])
})

test('matching patch quotes do not establish lexical context outside the hunk',async()=>{
  const file=capture({kind:'folder',files:[{path:'example.py',text:'note = """\nx = 5 / 0\n"""'}]})
  assert.match(await report(file),/No candidate findings/)
  const patch='--- a/example.py\n+++ b/example.py\n@@ -2 +2 @@\n-example text\n+x = 5 / 0\n'
  const text=await report(capture({kind:'diff',patch}))
  assert.match(text,/Citation: exact snapshot line match/)
  assert.match(text,/Unknown lexical context:.*string or comment/)
})

test('private producer identity survives reopening separately from correction count',async t=>{
  const snapshot=capture({kind:'folder',files:[{path:'example.py',text:'hello = 1'}]})
  const draft=await review(snapshot,'Check',new AbortController().signal)
  const base={snapshot,requirement:'Check',id:'synthetic',revision:1,state:'held' as const,events:[],issues:[]}
  assert.match(draft.producer!.rules,/^[0-9a-f]{64}$/)
  assert.match(draft.producer!.policy,/^[0-9a-f]{64}$/)
  const dir=await mkdtemp(join(tmpdir(),'shaa-producer-'))
  let reopened:Store|undefined
  t.after(()=>{reopened?.close();return rm(dir,{recursive:true,force:true})})
  const path=join(dir,'fixture.sqlite')
  const db=new Store(path)
  const ids=new Map<string,string>()
  try {
    for(const rules of ['a'.repeat(64),'b'.repeat(64)]) {
      const job=db.create(rules,rules,'Check',snapshot,tester,1,true)
      assert.equal(db.finish(db.claim(job.id,1)!,{...draft,producer:{...draft.producer!,rules}}),true)
      ids.set(job.id,rules)
    }
  } finally {db.close()}
  reopened=new Store(path)
  for(const [id,rules] of ids) {
    const text=reopened.reportBytes(reopened.get(id))
    assert.ok(text.includes(`Offline rules SHA-256: ${rules}`))
    assert.ok(text.includes(`Runtime: Node ${process.version}`))
    assert.match(text,/Report version: 1/)
  }
  assert.match(privateReport({...base,draft:{...draft,producer:undefined}}),/tool versions: not recorded/)
})

test('patch coverage omits padded gaps and removed lines from scanned ranges',async()=>{
  const patch='--- a/greet.py\n+++ b/greet.py\n@@ -3 +3 @@\n-old\n+new\n@@ -10 +10 @@\n-old2\n+new2\n'
  const text=await report(capture({kind:'diff',patch}))
  assert.match(text,/"new\/greet.py"; rule-scanned: 3-3, 10-10; unread: none/)
  assert.doesNotMatch(text,/"old\/greet.py"; rule-scanned: \d/)
  assert.match(text,/omitted lines are unavailable/)
})
