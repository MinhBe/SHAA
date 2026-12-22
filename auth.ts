import { randomBytes, timingSafeEqual } from 'node:crypto'

export type Actor = { id: string; department: 'testing' | 'data'; manager: boolean }

const SESSION_TTL_MS = 8 * 60 * 60 * 1000
const OPERATORS: readonly Actor[] = [
  { id: 'testing-head', department: 'testing', manager: true },
  { id: 'tester-1', department: 'testing', manager: false },
  { id: 'tester-2', department: 'testing', manager: false },
  { id: 'tester-3', department: 'testing', manager: false },
  { id: 'data-head', department: 'data', manager: true },
  { id: 'data-1', department: 'data', manager: false },
]

/** Process-local credentials for a trusted machine; never expose codes() over HTTP. */
export class Sessions {
  #operators: { actor: Actor; code: string }[] = []
  #sessions = new Map<string, { actor: Actor; expiresAt: number }>()

  constructor() {
    const used = new Set<string>()
    for (const actor of OPERATORS) {
      let code: string
      do { code = randomBytes(16).toString('hex') } while (used.has(code))
      used.add(code)
      this.#operators.push({ actor: { ...actor }, code })
    }
  }

  /** Local console provisioning only. Returned entries are copies. */
  codes(): { id: string; code: string }[] {
    return this.#operators.map(({ actor, code }) => ({ id: actor.id, code }))
  }

  login(code: string): string | null {
    if (typeof code !== 'string' || code.length !== 32 || !/^[a-f0-9]+$/.test(code)) return null
    const candidate = Buffer.from(code, 'hex')
    let actor: Actor | undefined
    for (const operator of this.#operators) {
      if (timingSafeEqual(candidate, Buffer.from(operator.code, 'hex'))) actor = operator.actor
    }
    if (!actor) return null

    const now = Date.now()
    // Reclaim expired records without timers or process-global state.
    for (const [token, session] of this.#sessions) {
      if (session.expiresAt <= now) this.#sessions.delete(token)
    }
    let token: string
    do { token = randomBytes(32).toString('hex') } while (this.#sessions.has(token))
    this.#sessions.set(token, { actor, expiresAt: now + SESSION_TTL_MS })
    return token
  }

  /** Absolute eight-hour lifetime; resolving does not renew the session. */
  resolve(token: string): Actor | null {
    const session = this.#sessions.get(token)
    if (!session) return null
    if (session.expiresAt <= Date.now()) {
      this.#sessions.delete(token)
      return null
    }
    return { ...session.actor }
  }

  logout(token: string): void {
    this.#sessions.delete(token)
  }
}
