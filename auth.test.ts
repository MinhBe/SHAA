import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Sessions, type Actor } from './auth.ts'

const actors: Actor[] = [
  { id: 'testing-head', department: 'testing', manager: true },
  { id: 'tester-1', department: 'testing', manager: false },
  { id: 'tester-2', department: 'testing', manager: false },
  { id: 'tester-3', department: 'testing', manager: false },
  { id: 'data-head', department: 'data', manager: true },
  { id: 'data-1', department: 'data', manager: false },
]

test('each operator receives a distinct code and the correct identity', () => {
  const sessions = new Sessions()
  const codes = sessions.codes()
  assert.deepEqual(codes.map(entry => entry.id), actors.map(actor => actor.id))
  assert.equal(new Set(codes.map(entry => entry.code)).size, actors.length)
  for (const [index, entry] of codes.entries()) {
    assert.match(entry.code, /^[a-f0-9]{32}$/)
    const token = sessions.login(entry.code)
    assert(token)
    assert.match(token, /^[a-f0-9]{64}$/)
    assert.notEqual(token, entry.code)
    assert.deepEqual(sessions.resolve(token), actors[index])
    assert.equal(sessions.resolve(entry.code), null)
    assert.equal(sessions.login(token), null)
  }
})

test('unknown, malformed and whitespace-modified credentials fail closed', () => {
  const sessions = new Sessions()
  const code = sessions.codes()[0]!.code
  for (const invalid of ['', 'tester-1', '0'.repeat(32), ` ${code}`, `${code}\n`, null, {}, 42]) {
    assert.equal(sessions.login(invalid as string), null)
    assert.equal(sessions.resolve(invalid as string), null)
    assert.doesNotThrow(() => sessions.logout(invalid as string))
  }
})

test('instances do not share access codes or sessions', () => {
  const first = new Sessions()
  const second = new Sessions()
  const secondCodes = new Set(second.codes().map(entry => entry.code))
  for (const { code } of first.codes()) {
    assert.equal(secondCodes.has(code), false)
    assert.equal(second.login(code), null)
  }
  const token = first.login(first.codes()[0]!.code)!
  assert.equal(second.resolve(token), null)
})

test('login issues independent tokens and logout revokes only the specified token', () => {
  const sessions = new Sessions()
  const code = sessions.codes()[0]!.code
  const first = sessions.login(code)!
  const second = sessions.login(code)!
  assert.notEqual(first, second)
  sessions.logout(first)
  sessions.logout(first)
  assert.equal(sessions.resolve(first), null)
  assert.deepEqual(sessions.resolve(second), actors[0])
  assert(sessions.login(code))
})

test('returned codes and actors cannot mutate authentication state', () => {
  const sessions = new Sessions()
  const codes = sessions.codes()
  const code = codes[1]!.code
  codes[1]!.code = 'changed'
  codes[1]!.id = 'testing-head'
  codes.length = 0
  const token = sessions.login(code)!
  const actor = sessions.resolve(token)!
  actor.id = 'testing-head'
  actor.manager = true
  actor.department = 'data'
  assert.deepEqual(sessions.resolve(token), actors[1])
  assert.equal(sessions.codes()[1]!.code, code)
  assert.equal(sessions.login('changed'), null)
})

test('sessions expire at eight hours without sliding on resolve', t => {
  const start = 1_800_000_000_000
  t.mock.method(Date, 'now', () => start)
  const sessions = new Sessions()
  const code = sessions.codes()[0]!.code
  const token = sessions.login(code)!
  t.mock.method(Date, 'now', () => start + 8 * 60 * 60 * 1000 - 1)
  assert(sessions.resolve(token))
  t.mock.method(Date, 'now', () => start + 8 * 60 * 60 * 1000)
  assert.equal(sessions.resolve(token), null)
  const renewed = sessions.login(code)!
  assert(sessions.resolve(renewed))
  t.mock.method(Date, 'now', () => start)
  assert.equal(sessions.resolve(token), null)
})
