import { test } from 'node:test'
import assert from 'node:assert/strict'
import { smoke } from './model-smoke.ts'

test('two isolated synthetic calls cannot produce an accepted result or fake usage', async () => {
  const result = await smoke()
  assert.equal(result.calls.length, 2)
  assert.notEqual(result.calls[0].model, result.calls[1].model)
  assert.equal(result.matches, true)
  assert.equal(result.status, 'SHALLOW_VERIFICATION')
  assert.equal(result.calls[0].inputTokens, null)
  assert.doesNotMatch(JSON.stringify(result), /toy.py|total =/)
})
