import {test} from 'node:test'
import assert from 'node:assert/strict'
import {toolWait,queueWait,dataWait} from './policy.ts'
import {referenceQueueWait,referenceToolWait,referenceDataWait} from './wait-policy.ts'

test('Rust WASM matches reference on independent wait thresholds including timestamps above 32 bits',()=>{
  const base=Date.UTC(2026,11,22)
  for(const delta of [-1,0,299999,300000,300001,899999,900000,900001,959999,960000,960001,2**33]) {
    for(const workload of [0,60_000,2**32]) {
      assert.deepEqual(toolWait(base+delta,base,workload),referenceToolWait(base+delta,base,workload))
      assert.deepEqual(queueWait(base+delta,base,workload),referenceQueueWait(base+delta,base,workload))
    }
    for(const jobs of [[],['complete'],['data'],['data','complete'],['data','human'],['capacity'],['stopped','data'],['data','working']] as const) {
      for(const since of [null,base]) assert.deepEqual(dataWait(base+delta,since,jobs),referenceDataWait(base+delta,since,jobs))
    }
  }
})

test('WASM adapters reject malformed clocks, unknown states and unsafe estimates',()=>{
  for(const bad of [-1,1.5,Infinity,NaN,Number.MAX_SAFE_INTEGER+1]) {
    assert.throws(()=>queueWait(bad,0,0),RangeError)
    assert.throws(()=>toolWait(0,0,bad),RangeError)
    assert.throws(()=>dataWait(0,bad,['data']),RangeError)
  }
  assert.throws(()=>queueWait(0,0,Number.MAX_SAFE_INTEGER),RangeError)
  assert.throws(()=>dataWait(0,null,['other' as 'working']),TypeError)
})
