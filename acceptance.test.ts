import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import type { Input, Review } from './contracts.ts'
import { start, fetch, tester } from './test-client.ts'
import { Store } from './store.ts'
import { capture } from './intake.ts'
import { review as runOffline } from './workers.ts'

const input: Input = {
  kind: 'folder',
  files: [{ path: 'example.py', text: 'def greet():\n    return "hello"\n' }],
}

async function request(url: string, path: string, body?: object, origin?: string) {
  const response = await fetch(`${url}${path}`, body === undefined ? {} : {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
    body: JSON.stringify(body),
  })
  return { response, body: await response.json() }
}

async function create(url: string, key = randomUUID()) {
  const result = await request(url, '/api/reviews', { key, level:1, small:true, requirement: 'Review the greeting', input })
  assert.ok(result.response.ok, `create failed: ${JSON.stringify(result.body)}`)
  return result.body as Review
}

async function settled(url: string, review: Review): Promise<Review> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const result = await request(url, `/api/reviews/${review.id}/${review.revision}`)
    assert.equal(result.response.status, 200)
    const current = result.body as Review
    if (current.state !== 'queued') return current
    await delay(25)
  }
  assert.fail(`review ${review.id}/${review.revision} stayed queued`)
}

test('revision downloads separate private evidence from fixed coordination codes', async () => {
  const app = await start(':memory:')
  try {
    const original = await settled(app.url, await create(app.url))
    const base = `${app.url}/api/reviews/${original.id}/1`
    const report = await fetch(`${base}/report`)
    assert.equal(report.status, 200)
    assert.match(report.headers.get('content-disposition') ?? '', /^attachment;/)
    assert.match(report.headers.get('content-type') ?? '', /^text\/plain/)
    const text=await report.text()
    assert.match(text, /Review the greeting/)
    assert.match(text, /Requester: "tester-1"/)
    assert.match(text, /Run approved by: "tester-1"/)
    assert.match(text, /Input kind: folder/)
    assert.match(text, /Report version: 1/)
    assert.match(text, /Requirement 1: "Review the greeting" — NOT ASSESSED/)
    const status = await fetch(`${base}/status`)
    assert.equal(await status.text(), 'PENDING | HUMAN_REVIEW_REQUIRED')
    assert.equal((await fetch(`${base}/report`, {headers:{origin:'http://example.invalid'}})).status,403)
    assert.equal((await fetch(`${base}/status`, {method:'POST'})).status,405)
    assert.equal((await fetch(`${app.url}/api/reviews/${original.id}/2/report`)).status,404)
  } finally { await app.close() }
})

test('a corrupted persisted draft cannot be downloaded or regenerated after restart', async ()=>{
  const directory=await mkdtemp(join(tmpdir(),'shaa-draft-'))
  const path=join(directory,'reviews.sqlite')
  try {
    const first=await start(path)
    let record:Review
    try {record=await settled(first.url,await create(first.url))} finally {await first.close()}
    const fixture=new DatabaseSync(path)
    try {
      const changed=fixture.prepare('UPDATE drafts SET body=? WHERE id=? AND rev=1').run('changed fixture',record.id)
      assert.equal(changed.changes,1)
    } finally {fixture.close()}
    const second=await start(path)
    try {
      const result=await request(second.url,`/api/reviews/${record.id}/1/report`)
      assert.equal(result.response.status,409)
      assert.match(result.body.error,/integrity/)
      assert.doesNotMatch(result.body.error,/changed fixture/)
    } finally {await second.close()}
  } finally {await rm(directory,{recursive:true,force:true})}
})

test('activity replay is revision-bound, ordered and does not retransmit private snapshots or issues',async t=>{
  const app=await start(':memory:')
  t.after(()=>app.close())
  const record=await settled(app.url,await create(app.url))
  const path=`/api/reviews/${record.id}`
  const page=async (after:number)=>request(app.url,`${path}/1/events?after=${after}&limit=2`)
  const first=await page(0)
  assert.equal(first.response.status,200)
  assert.deepEqual(first.body.events,record.events.slice(0,2).map((text,index)=>({sequence:index+1,text})))
  assert.equal(first.body.more,true)
  const cursor=record.events.length
  const empty=await page(cursor)
  assert.equal(empty.body.more,false)
  assert.deepEqual(empty.body.events,[])
  assert.equal((await page(cursor+1)).response.status,409)
  await request(app.url,path,{action:'issue',key:randomUUID(),revision:1,level:1,message:'Private issue body'})
  const change=await page(cursor)
  assert.equal(change.body.events[0].sequence,cursor+1)
  assert.equal(change.body.issueCount,1)
  assert.doesNotMatch(JSON.stringify(change.body),/snapshot|Private issue body|requirement|findings|greeting/i)
  await request(app.url,path,{action:'update',key:randomUUID(),revision:1,requirement:'New scope'})
  const history=await page(cursor+1)
  assert.equal(history.body.latest,2)
  assert.equal(history.body.revision,1)
  assert.match(history.body.events[0].text,/Superseded/)
  for(const query of ['after=-1','after=1.2','after=0&limit=0','after=0&limit=101','after=1&after=0']) {
    assert.equal((await request(app.url,`${path}/1/events?${query}`)).response.status,400)
  }
})

test('creation is idempotent and conflicting reuse is rejected', async () => {
  const app = await start(':memory:')
  try {
    const key = randomUUID()
    const first = await create(app.url, key)
    const replay = await create(app.url, key)
    assert.equal(replay.id, first.id)
    assert.equal(replay.revision, first.revision)
    const conflict = await request(app.url, '/api/reviews', {
      key, level:1, small:true, requirement: 'A different requirement', input,
    })
    assert.equal(conflict.response.status, 409)
    assert.equal(typeof conflict.body.error, 'string')
    const list = await request(app.url, '/api/reviews')
    assert.equal(list.response.status, 200)
    assert.equal(list.body.length, 1)
    assert.equal(list.body[0].id, first.id)
    assert.deepEqual(Object.keys(list.body[0]).sort(), ['id','requirement','revision','state'])
  } finally {
    await app.close()
  }
})

test('updates preserve history, reject stale writes, and record an issue', async () => {
  const app = await start(':memory:')
  try {
    const original = await settled(app.url, await create(app.url))
    const key = randomUUID()
    const update = { key, revision: original.revision, action: 'update', requirement: 'Review the revised requirement' }
    const changed = await request(app.url, `/api/reviews/${original.id}`, update)
    assert.ok(changed.response.ok, JSON.stringify(changed.body))
    const next = changed.body as Review
    assert.equal(next.id, original.id)
    assert.ok(next.revision > original.revision)
    assert.equal(next.requirement, update.requirement)
    const replay = await request(app.url, `/api/reviews/${original.id}`, update)
    assert.ok(replay.response.ok)
    assert.equal(replay.body.revision, next.revision)
    const reused = await request(app.url, `/api/reviews/${original.id}`, { ...update, requirement: 'Conflicting replay' })
    assert.equal(reused.response.status, 409)
    assert.equal(typeof reused.body.error, 'string')

    const stale = await request(app.url, `/api/reviews/${original.id}`, {
      key: randomUUID(), revision: original.revision, action: 'stop',
    })
    assert.equal(stale.response.status, 409)
    assert.equal(typeof stale.body.error, 'string')
    const history = await request(app.url, `/api/reviews/${original.id}/${original.revision}`)
    assert.equal(history.response.status, 200)
    assert.equal(history.body.requirement, original.requirement)
    assert.equal(history.body.revision, original.revision)

    const current = await settled(app.url, next)
    const issue = await request(app.url, `/api/reviews/${original.id}`, {
      key: randomUUID(), revision: current.revision, action: 'issue', level: 2, message: 'Synthetic issue',
    })
    assert.ok(issue.response.ok, JSON.stringify(issue.body))
    assert.ok(issue.body.issues.some((item: { level: number; message: string; due: string }) =>
      item.level === 2 && item.message === 'Synthetic issue' && typeof item.due === 'string' && item.due.length > 0))
    const list = await request(app.url, '/api/reviews')
    assert.equal(list.body.length, 1)
    assert.equal(list.body[0].revision, issue.body.revision)
  } finally {
    await app.close()
  }
})

test('stop changes the current review and prevents stale writes', async () => {
  const app = await start(':memory:')
  try {
    const review = await create(app.url)
    const stopped = await request(app.url, `/api/reviews/${review.id}`, {
      key: randomUUID(), revision: review.revision, action: 'stop',
    })
    assert.ok(stopped.response.ok, JSON.stringify(stopped.body))
    assert.equal(stopped.body.state, 'stopped')
    const stale = await request(app.url, `/api/reviews/${review.id}`, {
      key: randomUUID(), revision: review.revision, action: 'update', requirement: 'Stale change',
    })
    assert.equal(stale.response.status, 409)
    assert.equal(typeof stale.body.error, 'string')
    const stored = await request(app.url, `/api/reviews/${review.id}/${stopped.body.revision}`)
    assert.equal(stored.body.state, 'stopped')
  } finally {
    await app.close()
  }
})

test('a browser from a different origin cannot mutate reviews', async () => {
  const app = await start(':memory:')
  try {
    const denied = await request(app.url, '/api/reviews', {
      key: randomUUID(), requirement: 'Review the greeting', input,
    }, 'http://example.invalid')
    assert.equal(denied.response.status, 403)
    assert.equal(typeof denied.body.error, 'string')
    const list = await request(app.url, '/api/reviews')
    assert.deepEqual(list.body, [])
  } finally {
    await app.close()
  }
})

test('restart picks up unfinished reviews and records real offline stages once', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shaa-queue-'))
  const database = join(directory, 'reviews.sqlite')
  try {
    const db = new Store(database)
    const queued = [1,2].map(n => db.create(randomUUID(), `intent-${n}`, `Check ${n}`, capture(input),tester,1,true))
    db.close()
    const app = await start(database)
    try {
      for (const job of queued) {
        const result = await settled(app.url, job)
        assert.equal(result.state, 'held')
        const stages = result.events.map(line => line.split(' · ')[1])
        assert.deepEqual(stages.slice(1,-1), [
          'Offline attempt 1 claimed.',
          'Offline assessment started.', 'Builder pass 1 started.',
          'Consistency check 1: PASS.', 'Draft version 1 prepared.',
          'Template check 1: PASS. Not independent verification.',
        ])
      }
    } finally { await app.close() }
  } finally { await rm(directory, { recursive:true, force:true }) }
})

test('restart rechecks an expired missing-data wait before dispatch',async ()=>{
  const directory=await mkdtemp(join(tmpdir(),'shaa-wait-'))
  const path=join(directory,'reviews.sqlite')
  try {
    const past=Date.now()-301000
    const db=new Store(path,()=>past)
    const excluded=capture({kind:'folder',files:[{path:'notes.txt',text:'Notes'}]})
    const created=db.create('waiting','wait','Check',excluded,tester,1,true)
    assert.equal(created.state,'waiting')
    db.close()
    const app=await start(path)
    try {
      const stored=await request(app.url,`/api/reviews/${created.id}`)
      assert.equal(stored.body.state,'stopped')
      assert.equal(stored.body.attempt,undefined)
      assert.equal(stored.body.draft,null)
    } finally {await app.close()}
  } finally {await rm(directory,{recursive:true,force:true})}
})

test('stop, update and late completion are isolated while another review waits in the slot',async t=>{
  const gate=Promise.withResolvers<void>()
  let running:AbortSignal|undefined
  const inputs:string[]=[]
  const app=await start(':memory:',async (snapshot,requirement,signal,record)=>{
    inputs.push(requirement)
    if(inputs.length===1) {
      running=signal
      await gate.promise
      // A synthetic worker ignores cancellation and returns after Stop.
      return runOffline(snapshot,requirement,new AbortController().signal)
    }
    return runOffline(snapshot,requirement,signal,record)
  })
  t.after(async ()=>{gate.resolve();await app.close()})
  const active=await create(app.url)
  const queued=await create(app.url)
  const changing=await create(app.url)
  const command=(job:Review,action:string)=>request(app.url,`/api/reviews/${job.id}`,{
    key:randomUUID(),revision:1,action,requirement:'Only replacement work may start',
  })
  assert.equal((await command(queued,'stop')).body.state,'stopped')
  const replacement=(await command(changing,'update')).body
  assert.equal(replacement.revision,2)
  assert.equal(running?.aborted,false)
  assert.equal((await command(active,'stop')).body.attempt.outcome,'cancelled')
  assert.equal(running?.aborted,true)
  gate.resolve()
  assert.equal((await settled(app.url,replacement)).state,'held')
  assert.deepEqual(inputs,['Review the greeting','Only replacement work may start'])
  for(const job of [active,queued,changing]) {
    const original=await settled(app.url,job)
    assert.equal(original.state,'stopped')
    assert.equal(original.draft,null)
  }
})

test('shutdown aborts active work without dispatching the backlog until restart',async ()=>{
  const directory=await mkdtemp(join(tmpdir(),'shaa-shutdown-'))
  const path=join(directory,'reviews.sqlite')
  try {
    let calls=0
    const app=await start(path,async (_snapshot,_requirement,signal)=>{
      calls++
      return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
    })
    const jobs:Review[]=[]
    try {jobs.push(await create(app.url),await create(app.url))}
    finally {await app.close()}
    assert.equal(calls,1)
    const resumed=await start(path)
    try {
      for(const [i,job] of jobs.entries()) {
        const done=await settled(resumed.url,job)
        assert.equal(done.state,'held')
        assert.equal(done.attempt?.number,i===0?2:1)
      }
    } finally {await resumed.close()}
  } finally {await rm(directory,{recursive:true,force:true})}
})

test('worker death stops only its own execution and never creates a fallback draft',async t=>{
  let calls=0
  const app=await start(':memory:',async (...args)=>{
    if(++calls===1) throw Error('private fixture failure')
    return runOffline(...args)
  })
  t.after(()=>app.close())
  const failed=await settled(app.url,await create(app.url))
  assert.equal(failed.state,'stopped')
  assert.equal(failed.draft,null)
  assert.equal(failed.draftDigest,undefined)
  assert.equal(failed.attempt?.outcome,'worker_failed')
  assert.doesNotMatch(JSON.stringify(failed),/private fixture failure/)
  assert.equal((await fetch(`${app.url}/api/reviews/${failed.id}/1/report`)).status,409)
  assert.equal((await settled(app.url,await create(app.url))).state,'held')
  assert.equal(calls,2)
})

test('failure to persist a valid draft does not trigger a second finish with fabricated output',async t=>{
  const finish=Store.prototype.finish
  let calls=0
  t.mock.method(Store.prototype,'finish',function(this:Store,...args:Parameters<typeof finish>){
    if(++calls===1) throw Error('fixture commit failed')
    return finish.apply(this,args)
  })
  const app=await start(':memory:')
  t.after(()=>app.close())
  const failed=await settled(app.url,await create(app.url))
  assert.equal(calls,1)
  assert.equal(failed.attempt?.outcome,'storage_failed')
  assert.equal(failed.draft,null)
  assert.equal(failed.state,'stopped')
})

test('a claimed attempt interrupted on disk is superseded and documented after restart',async ()=>{
  const directory=await mkdtemp(join(tmpdir(),'shaa-recover-'))
  const path=join(directory,'reviews.sqlite')
  try {
    const db=new Store(path)
    const created=db.create('attempt-key','initial','Check output',capture(input),tester,1,true)
    const interrupted=db.claim(created.id,1)!
    assert.equal(db.recordStage(interrupted,'Builder pass 1 started.'),true)
    db.close()
    const app=await start(path)
    try {
      const saved=await settled(app.url,created)
      assert.equal(saved.attempt?.number,2)
      assert.notEqual(saved.attempt?.id,interrupted.attempt?.id)
      assert.equal(saved.state,'held')
      const report=await (await fetch(`${app.url}/api/reviews/${created.id}/1/report`)).text()
      assert.ok(report.includes(`Offline attempt 2: ${saved.attempt!.id}`))
      assert.ok(report.includes(`Interrupted attempt 1 (${interrupted.attempt!.id})`))
      assert.match(report,/Attempt elapsed: \d+ ms/)
    } finally {await app.close()}
  } finally {await rm(directory,{recursive:true,force:true})}
})

test('startup dispatch rotates between requesters and skips unapproved jobs', async () => {
  const directory=await mkdtemp(join(tmpdir(),'shaa-fair-'))
  const path=join(directory,'reviews.sqlite')
  try {
    const store=new Store(path)
    const jobs=[tester,tester,{...tester,id:'tester-2'},tester].map((owner,i)=>
      store.create(randomUUID(),`request-${i}`,`task ${i}`,capture(input),owner,i===3?4:1,true))
    store.close()
    const app=await start(path)
    try {
      await settled(app.url,jobs[1])
      const history=await request(app.url,'/api/reviews')
      assert.equal(history.body.find((row:Review)=>row.id===jobs[3].id).state,'pending')
    } finally {await app.close()}
    const after=new Store(path)
    try {
      // list() orders by latest persisted revision write, newest first.
      assert.deepEqual(after.list().filter(x=>x.state==='held').reverse().map(x=>x.requirement),['task 0','task 2','task 1'])
    } finally {after.close()}
  } finally {await rm(directory,{recursive:true,force:true})}
})

test('restart neither runs pending work nor loses the requester or snapshot', async () => {
  const directory=await mkdtemp(join(tmpdir(),'shaa-approval-'))
  const path=join(directory,'reviews.sqlite')
  try {
    const first=await start(path)
    let pending:Review
    try {
      const response=await request(first.url,'/api/reviews',{key:randomUUID(),level:2,small:false,requirement:'Review',input})
      assert.equal(response.response.status,200)
      pending=response.body
      assert.equal(pending.state,'pending')
    } finally { await first.close() }
    const second=await start(path)
    try {
      const endpoint=`/api/reviews/${pending.id}`
      const stored=await request(second.url,endpoint)
      assert.deepEqual(stored.body,pending)
      const status=await fetch(`${second.url}${endpoint}/1/status`)
      assert.equal(await status.text(),'PENDING | RUN_APPROVAL_REQUIRED')
      const stopped=await request(second.url,endpoint,{key:randomUUID(),revision:1,action:'stop'})
      assert.equal(stopped.body.state,'stopped')
      assert.equal(stopped.body.draft,null)
      assert.equal((await request(second.url,endpoint,{key:randomUUID(),revision:1,action:'approve'})).response.status,409)
    } finally { await second.close() }
  } finally { await rm(directory,{recursive:true,force:true}) }
})

test('reviews and revision history survive a database restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shaa-acceptance-'))
  const database = join(directory, 'reviews.sqlite')
  try {
    const first = await start(database)
    let original: Review
    let latest: Review
    try {
      original = await settled(first.url, await create(first.url))
      const result = await request(first.url, `/api/reviews/${original.id}`, {
        key: randomUUID(), revision: original.revision, action: 'update', requirement: 'Persisted revision',
      })
      assert.ok(result.response.ok, JSON.stringify(result.body))
      latest = await settled(first.url, result.body as Review)
    } finally {
      await first.close()
    }
    const second = await start(database)
    try {
      const list = await request(second.url, '/api/reviews')
      assert.equal(list.response.status, 200)
      assert.equal(list.body.length, 1)
      assert.equal(list.body[0].id, latest.id)
      assert.equal(list.body[0].revision, latest.revision)
      assert.equal(list.body[0].requirement, 'Persisted revision')
      const history = await request(second.url, `/api/reviews/${original.id}/${original.revision}`)
      assert.equal(history.response.status, 200)
      assert.equal(history.body.requirement, original.requirement)
      assert.deepEqual(history.body.snapshot, original.snapshot)
    } finally {
      await second.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
