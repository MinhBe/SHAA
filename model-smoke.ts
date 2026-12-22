import { once } from 'node:events'
import { createServer } from 'node:http'
import { isDeepStrictEqual } from 'node:util'
import { capture } from './intake.ts'
import { suggest } from './provider.ts'

// Never read submissions or the review database. Two responses exercise the wire
// format, not model independence. The stub has no measured inference usage.
export async function smoke() {
  const file = { path: 'toy.py', text: 'total = 1  ' }
  const snapshot = capture({ kind: 'folder', files: [file] })
  const requirement = 'Avoid trailing spaces.'
  const stub = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (body.length > 8192) { res.writeHead(413).end(); return }
    }
    try {
      const { model, messages } = JSON.parse(body)
      if (!['demo-builder','demo-checker'].includes(model) || messages.length !== 2 ||
          !isDeepStrictEqual(JSON.parse(messages[1].content), {requirement, files:[file]})) {
        res.writeHead(400).end(); return
      }
      const findings = [{path:file.path, line:1, quote:file.text, message:'style: Remove trailing spaces.'}]
      res.end(JSON.stringify({model, choices:[{finish_reason:'stop', message:{role:'assistant', content:JSON.stringify({findings})}}]}))
    } catch { res.writeHead(400).end() }
  })
  stub.listen(0, '127.0.0.1')
  await once(stub, 'listening')
  try {
    const address = stub.address()
    if (!address || typeof address === 'string') throw Error('No loopback port')
    const results = await Promise.all(['demo-builder','demo-checker'].map(model =>
      suggest({port:address.port, model},snapshot,requirement,AbortSignal.timeout(5000))))
    return {mode:'loopback stub, no inference', status:'SHALLOW_VERIFICATION',
      matches:isDeepStrictEqual(results[0].findings,results[1].findings),
      calls:results.map(({model,inputTokens,outputTokens})=>({model,inputTokens,outputTokens}))}
  } finally {
    stub.closeAllConnections()
    await new Promise<void>(resolve=>stub.close(()=>resolve()))
  }
}

if (import.meta.main) console.log(JSON.stringify(await smoke(),null,2))
