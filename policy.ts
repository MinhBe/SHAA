import { readFileSync } from 'node:fs'
import type { Review } from './contracts.ts'

// Only load the product's own Rust policy artifact, never a submitted module.
const artifact = new URL('./core/target/wasm32-unknown-unknown/release/examples/policy.wasm',import.meta.url)
const wasm = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(artifact)),{}).exports
const permit = wasm.permits as (action:number,state:number)=>number
const retry = wasm.retry_failure as (attempt:number)=>number
export function permits(action:unknown,state:Review['state']) {
  return typeof action==='string' && permit(['stop','update','issue','commit'].indexOf(action),['queued','held','stopped'].indexOf(state))===1
}
export function retryFailure(attempt:number) { return retry(attempt)===1 }
