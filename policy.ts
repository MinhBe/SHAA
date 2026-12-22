import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import type { Review } from './contracts.ts'
import type { WaitJob } from './wait-policy.ts'

// Only load the product's own Rust policy artifact, never a submitted module.
const artifact = new URL('./core/target/wasm32-unknown-unknown/release/examples/policy.wasm',import.meta.url)
const bytes = readFileSync(artifact)
export const policyDigest = createHash('sha256').update(bytes).digest('hex')
const wasm = new WebAssembly.Instance(new WebAssembly.Module(bytes),{}).exports
const permit = wasm.permits as (action:number,state:number)=>number
const retry = wasm.retry_failure as (attempt:number)=>number
const read = wasm.can_read as (owner:number,sameDepartment:number,manager:number)=>number
const approve = wasm.can_approve as (owner:number,sameDepartment:number,manager:number,level:number,small:number)=>number

export type PolicyOwner = { id:string; department:string }
export type PolicyActor = PolicyOwner & { manager:boolean }

// Supply authenticated actors and persisted owners, never request-body claims.
export function canRead(actor:PolicyActor,owner:PolicyOwner):boolean {
  return read(Number(actor.id===owner.id),Number(actor.department===owner.department),Number(actor.manager))===1
}
export function canApprove(actor:PolicyActor,owner:PolicyOwner,level:number,small:boolean):boolean {
  // WASM i32 conversion would otherwise truncate fractions and wrap large values.
  if (!Number.isInteger(level) || level<1 || level>4 || typeof small!=='boolean') return false
  return approve(Number(actor.id===owner.id),Number(actor.department===owner.department),Number(actor.manager),level,Number(small))===1
}

export function permits(action:unknown,state:Review['state']) {
  return typeof action==='string' && permit(['stop','update','issue','commit'].indexOf(action),['queued','held','stopped','pending','waiting'].indexOf(state))===1
}
export function retryFailure(attempt:number) { return retry(attempt)===1 }

function millis(value:number) {
  if(!Number.isSafeInteger(value) || value<0) throw new RangeError('Invalid milliseconds')
  return BigInt(value)
}
function elapsed(now:number,start:number) {
  const diff=millis(now)-millis(start)
  return diff>0n ? diff : 0n
}
export function toolWait(now:number,start:number,expected:number) {
  const overdue=wasm.tool_is_late as (elapsed:bigint,expected:bigint)=>number
  return {overdue:overdue(elapsed(now,start),millis(expected))===1}
}
export function queueWait(now:number,start:number,backlog:number) {
  const estimate=wasm.queue_estimate_ms as (backlog:bigint)=>bigint
  const late=wasm.queue_is_late as (elapsed:bigint,backlog:bigint)=>number
  const ms=millis(backlog)
  const estimateMs=Number(estimate(ms))
  if(!Number.isSafeInteger(estimateMs)) throw new RangeError('Invalid queue estimate')
  return {estimateMs,slipped:late(elapsed(now,start),ms)===1}
}
export function dataWait(now:number,since:number|null,jobs:readonly WaitJob[]) {
  const state=wasm.data_wait_state as (elapsed:bigint,mask:number)=>number
  if(!Array.isArray(jobs)) throw new TypeError('Expected job list')
  let mask=0
  for(const job of jobs) {
    const bit=['working','data','human','capacity','stopped','complete'].indexOf(job)
    if(bit<0) throw new TypeError('Unknown job state')
    mask|=1<<bit
  }
  const start=since===null?now:since
  const result=state(elapsed(now,start),mask)
  return {sinceMs:result===0?null:start,expired:result===2}
}
