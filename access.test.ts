import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { start } from './server.ts'

const submission = {level:3, small:true, requirement:'Synthetic request',input:{kind:'folder',files:[{path:'a.py',text:'a = 1'}]}}
test('login failure budget expires without disrupting an existing session', async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const app=await start(':memory:')
  t.after(()=>app.close())
  const url=app.url+'/api/session'
  const login=(code:string)=>fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code})})
  const cookie=(await login(app.codes[0].code)).headers.get('set-cookie')!.split(';')[0]
  for(let i=0;i<12;i++) assert.equal((await login('invalid')).status,401)
  const limited=await login(app.codes[1].code)
  assert.equal(limited.status,429)
  assert.equal(limited.headers.get('retry-after'),'60')
  assert.equal((await (await fetch(url,{headers:{cookie}})).json()).actor.id,app.codes[0].id)
  now+=59999
  assert.equal((await login('invalid')).headers.get('retry-after'),'1')
  now++
  assert.equal((await login(app.codes[1].code)).status,200)
})

test('department access, run approval, revision changes and logout are enforced by the API', async t=>{
  const app=await start(':memory:')
  t.after(()=>app.close())
  const root=app.url+'/api/reviews'
  assert.equal((await fetch(root)).status,401)
  async function login(id:string) {
    const code=app.codes.find(c=>c.id===id)?.code
    const res=await fetch(app.url+'/api/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code})})
    assert.equal(res.status,200)
    const cookie=res.headers.get('set-cookie')!
    assert.match(cookie,/HttpOnly/i)
    return cookie.split(';')[0]
  }
  const user=await login('tester-1'), manager=await login('testing-head'), peer=await login('tester-2'), other=await login('data-head')
  const stale={'x-shaa-operator':'tester-1',cookie:manager}
  assert.equal((await fetch(root,{headers:stale})).status,401)
  assert.equal((await fetch(root,{method:'POST',headers:{...stale,'content-type':'application/json'},
    body:JSON.stringify({...submission,key:randomUUID()})})).status,401)
  const own=await fetch(root,{headers:{cookie:manager,'x-shaa-operator':'testing-head'}})
  assert.equal(own.status,200)
  assert.deepEqual(await own.json(),[])
  const post=(cookie:string,path:string,data:object)=>fetch(root+path,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({key:randomUUID(),...data})})
  const key=randomUUID()
  const first=await (await post(user,'',{...submission,key,owner:{id:'data-head',department:'data'}})).json()
  assert.equal(first.owner.id,'tester-1')
  assert.equal(first.state,'pending')
  assert.equal(first.canApprove,false)
  assert.equal(first.canUpdate,true)
  const path='/'+first.id
  for(const cookie of [other,peer]) {
    assert.deepEqual(await (await fetch(root,{headers:{cookie}})).json(),[])
    for(const suffix of ['','/1','/1/report','/1/status','/1/events?after=0']) assert.equal((await fetch(root+path+suffix,{headers:{cookie}})).status,404)
    assert.equal((await post(cookie,path,{action:'stop',revision:1})).status,404)
  }
  const replay=await (await post(other,'',{...submission,key})).json()
  assert.notEqual(replay.id,first.id)
  assert.equal(replay.owner.id,'data-head')
  assert.equal(replay.state,'pending')
  assert.equal((await post(other,'/'+replay.id,{action:'approve',revision:1})).status,403)
  const pending=await (await fetch(root+path,{headers:{cookie:manager}})).json()
  assert.equal(pending.canApprove,true)
  assert.equal(pending.canUpdate,false)
  assert.equal(pending.events.length,1)
  assert.equal(pending.draft,null)
  assert.equal((await post(manager,path,{action:'update',revision:1,requirement:'Change scope'})).status,403)
  assert.equal((await post(user,path,{action:'approve',revision:1})).status,403)
  const approved=await (await post(manager,path,{action:'approve',revision:1})).json()
  assert.equal(approved.approvedBy,'testing-head')
  assert.equal(approved.state,'queued')
  const updated=await (await post(user,path,{action:'update',revision:1,requirement:'Recheck',level:1})).json()
  assert.equal(updated.state,'pending')
  assert.equal(updated.level,3)
  assert.equal(updated.approvedBy,undefined)
  assert.equal((await post(manager,path,{action:'approve',revision:1})).status,409)
  assert.equal((await fetch(app.url+'/api/session',{method:'DELETE',headers:{cookie:user}})).status,200)
  assert.equal((await fetch(root,{headers:{cookie:user}})).status,401)
})

test('invalid session and missing approval fields fail closed', async t=>{
  const app=await start(':memory:')
  t.after(()=>app.close())
  const endpoint=app.url+'/api/session'
  assert.deepEqual(await (await fetch(endpoint)).json(),{actor:null})
  const login=(code:string)=>fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code})})
  assert.equal((await login('not-a-code')).status,401)
  const session=await login(app.codes[0].code)
  const cookie=session.headers.get('set-cookie')!.split(';')[0]
  assert.match(session.headers.get('set-cookie')!,/SameSite=Strict/)
  for(const overrides of [{small:undefined},{level:undefined},{level:0},{small:'true'},{level:1.5}]) {
    const result=await fetch(app.url+'/api/reviews',{method:'POST',headers:{cookie,'content-type':'application/json'},
      body:JSON.stringify({...submission,...overrides,key:randomUUID()})})
    assert.equal(result.status,400)
  }
  assert.deepEqual(await (await fetch(app.url+'/api/reviews',{headers:{cookie}})).json(),[])
})
