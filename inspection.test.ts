import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { start } from './server.ts'

// Trusted synthetic input only. The real server binds an ephemeral loopback port
// and uses an in-memory database; no provider, browser, or external service.
const submission = {
  level: 1, small: true, requirement: 'Review synthetic greeting — café',
  input: { kind: 'folder', files: [{ path: 'greeting.py', text: 'def greet():\n    return "hello"\n' }] },
}

async function fixture(t: TestContext) {
  const app = await start(':memory:')
  t.after(() => app.close())
  async function login(id: string) {
    const code = app.codes.find(actor => actor.id === id)?.code
    assert.ok(code, `missing synthetic actor ${id}`)
    const response = await fetch(app.url + '/api/session', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }),
    })
    assert.equal(response.status, 200)
    const cookie = response.headers.get('set-cookie')
    assert.ok(cookie)
    return cookie.split(';')[0]
  }
  const requester = await login('tester-1')
  const head = await login('testing-head')
  const peer = await login('tester-2')
  const other = await login('data-head')
  const root = app.url + '/api/reviews'
  const post = (cookie: string, path: string, command: object) => fetch(root + path, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ key: randomUUID(), ...command }),
  })
  async function json(response: Response, status = 200) {
    const value = await response.json()
    assert.equal(response.status, status, JSON.stringify(value))
    return value
  }
  const created = await json(await post(requester, '', submission))
  const path = '/' + created.id
  const detail = async (cookie = head, revision = created.revision) =>
    json(await fetch(`${root}${path}/${revision}`, { headers: { cookie } }))
  async function held(revision = created.revision) {
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      const current = await detail(head, revision)
      if (current.state !== 'queued') {
        assert.equal(current.state, 'held')
        return current
      }
      await delay(10)
    }
    assert.fail(`synthetic review ${created.id}/${revision} did not settle`)
  }
  async function report(revision = created.revision) {
    const response = await fetch(`${root}${path}/${revision}/report`, { headers: { cookie: head } })
    assert.equal(response.status, 200)
    return Buffer.from(await response.arrayBuffer())
  }
  const current = await held()
  const bytes = await report()
  // Compute independently from the exact download bytes, not reconstructed JSON.
  const digest = createHash('sha256').update(bytes).digest('hex')
  const command = (overrides: object = {}) => ({
    action: 'inspect', revision: current.revision, digest,
    decision: 'needs_evidence', note: 'Synthetic independent evidence is needed.', confirmed: true,
    ...overrides,
  })
  return { requester, head, peer, other, root, path, current, bytes, digest, post, json, detail, held, report, command }
}

test('held detail binds inspection eligibility to actor and exact report bytes', async t => {
  const f = await fixture(t)
  assert.match(f.current.draftDigest, /^[a-f0-9]{64}$/)
  assert.equal(f.current.draftDigest, f.digest)
  assert.equal(f.current.canInspect, true)
  assert.deepEqual(f.current.inspections, [])
  const own = await f.detail(f.requester)
  assert.equal(own.canInspect, false)
  assert.equal(own.draftDigest, f.digest)
})

test('inspection rejects a different digest without recording a decision', async t => {
  const f = await fixture(t)
  const wrong = (f.digest[0] === '0' ? '1' : '0') + f.digest.slice(1)
  await f.json(await f.post(f.head, f.path, f.command({ digest: wrong })), 409)
  const after = await f.detail()
  assert.equal(after.state, 'held')
  assert.deepEqual(after.inspections, [])
  assert.deepEqual(await f.report(), f.bytes)
})

test('inspection denies requester and hides review from peers and other departments', async t => {
  const f = await fixture(t)
  await f.json(await f.post(f.requester, f.path, f.command()), 403)
  for (const cookie of [f.peer, f.other]) {
    await f.json(await f.post(cookie, f.path, f.command()), 404)
    for (const suffix of ['', `/${f.current.revision}`, `/${f.current.revision}/report`]) {
      await f.json(await fetch(f.root + f.path + suffix, { headers: { cookie } }), 404)
    }
  }
  assert.deepEqual((await f.detail()).inspections, [])
})

test('inspection requires revision, key, digest, allowed decision, note and explicit confirmation', async t => {
  const f = await fixture(t)
  // Missing binding fields must fail closed; the contract does not prescribe
  // whether their absence is a malformed request or a revision/draft conflict.
  for (const overrides of [{ revision: undefined }, { digest: undefined }]) {
    const response = await f.post(f.head, f.path, f.command(overrides))
    assert.ok([400, 409].includes(response.status), `missing binding returned ${response.status}`)
    await response.arrayBuffer()
  }
  const invalid = [
    { key: undefined },
    { decision: undefined }, { decision: 'accepted' },
    { note: undefined }, { note: '' }, { note: ' \n\t ' },
    { confirmed: undefined }, { confirmed: false }, { confirmed: 'true' },
  ]
  for (const overrides of invalid) {
    await t.test(JSON.stringify(overrides, (_key, value) => value === undefined ? '<missing>' : value), async () => {
      await f.json(await f.post(f.head, f.path, f.command(overrides)), 400)
    })
  }
  assert.equal((await f.detail()).state, 'held')
  assert.deepEqual((await f.detail()).inspections, [])
  assert.deepEqual(await f.report(), f.bytes)
})

for (const decision of ['needs_evidence', 'correction_required']) {
  test(`${decision} records an attributable inspection exactly once without accepting or rewriting the draft`, async t => {
    const f = await fixture(t)
    const command = f.command({ key: randomUUID(), decision })
    const result = await f.json(await f.post(f.head, f.path, command))
    assert.equal(result.state, 'held')
    assert.equal(result.draftDigest, f.digest)
    assert.equal(result.inspections.length, 1)
    const inspection = result.inspections[0]
    assert.equal(inspection.actorId, 'testing-head')
    assert.equal(inspection.digest, f.digest)
    assert.equal(inspection.decision, decision)
    assert.equal(inspection.note, command.note)
    assert.equal(typeof inspection.at, 'string')
    assert.ok(Number.isFinite(Date.parse(inspection.at)))
    const replay = await f.json(await f.post(f.head, f.path, command))
    assert.equal(replay.state, 'held')
    assert.deepEqual(replay.inspections, result.inspections)
    assert.deepEqual((await f.detail()).inspections, result.inspections)
    assert.deepEqual(await f.report(), f.bytes)

    await f.json(await f.post(f.requester, f.path, {
      action: 'issue', revision: f.current.revision, level: 1, message: 'Synthetic later issue.',
    }))
    await f.json(await f.post(f.head, f.path, f.command({ note: 'Synthetic follow-up inspection.' })))
    const after = await f.detail()
    assert.equal(after.state, 'held')
    assert.equal(after.inspections.length, 2)
    assert.deepEqual(after.inspections[0], inspection)
    assert.equal(after.draftDigest, f.digest)
    assert.deepEqual(await f.report(), f.bytes)
    const status = await fetch(`${f.root}${f.path}/${f.current.revision}/status`, { headers: { cookie: f.head } })
    assert.equal(status.status, 200)
    assert.equal(await status.text(), 'PENDING | HUMAN_REVIEW_REQUIRED')
  })
}

test('new revisions do not inherit inspection decisions or digest and preserve the old report', async t => {
  const f = await fixture(t)
  const inspected = await f.json(await f.post(f.head, f.path, f.command()))
  const next = await f.json(await f.post(f.requester, f.path, {
    action: 'update', revision: f.current.revision, requirement: 'Review changed synthetic greeting scope',
  }))
  assert.equal(next.revision, f.current.revision + 1)
  assert.equal(next.draft, null)
  assert.ok(next.draftDigest == null, 'an unreviewed revision must not retain a draft digest')
  assert.deepEqual(next.inspections, [])
  assert.equal(next.canInspect, false)
  const settled = await f.held(next.revision)
  const newBytes = await f.report(next.revision)
  assert.equal(settled.draftDigest, createHash('sha256').update(newBytes).digest('hex'))
  assert.notEqual(settled.draftDigest, f.digest)
  assert.deepEqual(settled.inspections, [])
  await f.json(await f.post(f.head, f.path, f.command({ revision: next.revision })), 409)
  assert.deepEqual((await f.detail(f.head, next.revision)).inspections, [])
  const history = await f.detail()
  assert.deepEqual(history.inspections, inspected.inspections)
  assert.equal(history.draftDigest, f.digest)
  assert.deepEqual(await f.report(), f.bytes)
})
