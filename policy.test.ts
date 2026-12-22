import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canRead, canApprove } from './policy.ts'

test('department access and approval matrix uses the Rust WASM policy', () => {
  const owner = { id:'requester', department:'engineering' }
  for (const self of [false,true]) for (const sameDepartment of [false,true]) {
    for (const manager of [false,true]) {
      const actor = { id:self ? owner.id : 'other', department:sameDepartment ? owner.department : 'sales', manager }
      assert.equal(canRead(actor,owner),self || (sameDepartment && manager))
      for (const small of [false,true]) for (const level of [1,2,3,4]) {
        assert.equal(canApprove(actor,owner,level,small),self ? small && level<=2 : sameDepartment && manager,
          JSON.stringify({actor,level,small}))
      }
    }
  }
})

test('invalid levels are denied before WASM integer coercion', () => {
  const owner = { id:'requester', department:'engineering' }
  const head = { id:'head', department:'engineering', manager:true }
  for (const level of [0,-1,5,1.5,NaN,Infinity,-Infinity,2**32+1]) {
    assert.equal(canApprove(head,owner,level,true),false)
    assert.equal(canApprove({...head,id:owner.id},owner,level,true),false)
  }
})
