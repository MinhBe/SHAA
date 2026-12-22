import { start as serve } from './server.ts'
import assert from 'node:assert/strict'

export const tester = { id:'tester-1', department:'testing', manager:false } as const
const cookies=new Map<string,string>()

export async function start(path:string,runner?:typeof import('./workers.ts').review) {
  const app=await serve(path,0,runner)
  try {
    const code=app.codes.find(c=>c.id===tester.id)?.code
    const response=await globalThis.fetch(app.url+'/api/session',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code})
    })
    assert.equal(response.status,200)
    assert.deepEqual((await response.json()).actor,tester)
    cookies.set(app.url,response.headers.get('set-cookie')!.split(';')[0])
    return {url:app.url,async close(){cookies.delete(app.url); await app.close()}}
  } catch(error) {await app.close(); throw error}
}

export function fetch(url:string,options:RequestInit={}) {
  const cookie=cookies.get(new URL(url).origin)
  assert.ok(cookie)
  const headers=new Headers(options.headers)
  headers.set('cookie',cookie)
  return globalThis.fetch(url,{...options,headers,redirect:'error'})
}
