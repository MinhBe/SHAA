import { readFileSync } from 'node:fs'
import type { Review } from './contracts.ts'

// Only load the product's own Rust policy artifact, never a submitted module.
const artifact = new URL('./core/target/wasm32-unknown-unknown/release/examples/policy.wasm',import.meta.url)
const wasm = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(artifact)),{}).exports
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
  return typeof action==='string' && permit(['stop','update','issue','commit'].indexOf(action),['queued','held','stopped'].indexOf(state))===1
}
export function retryFailure(attempt:number) { return retry(attempt)===1 }
