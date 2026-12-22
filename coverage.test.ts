import {test} from 'node:test'
import assert from 'node:assert/strict'
import {capture} from './intake.ts'
import {offlineReview,review} from './workers.ts'
import {privateReport} from './report.ts'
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

test('patch coverage omits padded gaps and removed lines from scanned ranges',async()=>{
  const patch='--- a/greet.py\n+++ b/greet.py\n@@ -3 +3 @@\n-old\n+new\n@@ -10 +10 @@\n-old2\n+new2\n'
  const text=await report(capture({kind:'diff',patch}))
  assert.match(text,/"new\/greet.py"; rule-scanned: 3-3, 10-10; unread: none/)
  assert.doesNotMatch(text,/"old\/greet.py"; rule-scanned: \d/)
  assert.match(text,/omitted lines are unavailable/)
})
