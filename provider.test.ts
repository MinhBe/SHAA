import assert from 'node:assert/strict'
import { createServer, type RequestListener } from 'node:http'
import { test, type TestContext } from 'node:test'
import { suggest } from './provider.ts'

const model = 'toy-qa:1'
const requirement = 'Use consistent spacing.'
const snapshot = {
  files: [{ path: 'toy.py', text: '# toy\r\nvalue=1  \r\n' }],
  digest: 'private-digest', excluded: ['not-sent.txt'], partial: false,
}
const finding = { path: 'toy.py', line: 2, quote: 'value=1  ', message: 'style: Add spaces around =.' }
const signal = new AbortController().signal
function completion(findings: unknown = [finding]) {
  return { model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ findings }) } }] }
}

async function fake(t: TestContext, handler: RequestListener) {
  const server = createServer(handler)
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => { server.close(); server.closeAllConnections() })
  const address = server.address()
  assert(address && typeof address !== 'string')
  return { port: address.port, model }
}

test('posts only synthetic review data and preserves exact evidence and usage', async t => {
  const config = await fake(t, async (req, res) => {
    assert.equal(req.method, 'POST')
    assert.equal(req.url, '/v1/chat/completions')
    assert.equal(req.headers.host, `127.0.0.1:${config.port}`)
    let body = ''
    for await (const chunk of req) body += chunk
    const data = JSON.parse(body)
    assert.equal(data.model, model)
    assert.equal(data.stream, false)
    assert.match(data.messages[0].content, /no security research/i)
    assert.deepEqual(JSON.parse(data.messages[1].content), { requirement, files: snapshot.files })
    res.end(JSON.stringify({ ...completion(), usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }))
  })
  assert.deepEqual(await suggest(config, snapshot, requirement, signal), {
    findings: [finding], model, inputTokens: 10, outputTokens: 5,
  })
})

test('missing usage is unknown, not zero', async t => {
  const config = await fake(t, (_, res) => res.end(JSON.stringify(completion([]))))
  assert.deepEqual(await suggest(config, snapshot, requirement, signal), {
    findings: [], model, inputTokens: null, outputTokens: null,
  })
})

test('rejects invalid configuration and oversized input before sending', async t => {
  let calls = 0
  const config = await fake(t, (_, res) => { calls++; res.end() })
  for (const name of ['b5', 'DSH-B5', 'dsh-b5:latest', 'local/B5', '', 'http://example.invalid'])
    await assert.rejects(suggest({ ...config, model: name }, snapshot, requirement, signal), /model/i)
  for (const port of [0, -1, 1.5, 65536])
    await assert.rejects(suggest({ port, model }, snapshot, requirement, signal), /port/i)
  await assert.rejects(suggest(config, snapshot, 'a'.repeat(300000), signal))
  await assert.rejects(suggest(config, snapshot, requirement, AbortSignal.abort()))
  assert.equal(calls, 0)
})

test('rejects the entire draft on malformed evidence, model mismatch or invalid receipts', async t => {
  let body: unknown
  const config = await fake(t, (_, res) => res.end(JSON.stringify(body)))
  for (body of [
    ...[{ line: 1 }, { line: 2.1 }, { line: 0 }, { path: 'other.py' }, { quote: 'value=1' },
      { message: '' }, { message: 'a'.repeat(4096) }, { verdict: 'PASS' }]
      .map(change => completion([finding, { ...finding, ...change }])),
    completion(Array(257).fill(finding)), { ...completion(), model: 'another' },
    { ...completion(), usage: { prompt_tokens: -1, completion_tokens: 1 } },
    { ...completion(), usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 1 } },
    { ...completion(), choices: [{ finish_reason: 'length', message: completion().choices[0].message }] },
    { ...completion(), choices: [{ message: { content: 'not JSON' } }] },
  ]) await assert.rejects(suggest(config, snapshot, requirement, signal))
})

test('does not follow redirects or buffer unbounded responses', async t => {
  let calls = 0
  const config = await fake(t, (_, res) => {
    if (++calls === 1) res.writeHead(307, { Location: '/redirected' }).end()
    else res.end(' '.repeat(300000) + JSON.stringify(completion()))
  })
  await assert.rejects(suggest(config, snapshot, requirement, signal))
  assert.equal(calls, 1)
  await assert.rejects(suggest(config, snapshot, requirement, signal))
})

test('aborts in-flight requests', async t => {
  const controller = new AbortController()
  const config = await fake(t, () => controller.abort())
  await assert.rejects(suggest(config, snapshot, requirement, controller.signal), { name: 'AbortError' })
})
