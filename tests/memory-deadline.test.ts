import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {MemorySDK} from '../src/memory-sdk.ts'
import {Store} from '../src/storage.ts'
import {ConfigSchema} from '../src/config.ts'
import type {Provider} from '../src/contracts.ts'

test('SDK deadline cancels original exchange once and close waits for durable receipt', async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'runweft-deadline-')),store=new Store(root)
 const session=store.createSession(root),task=store.task(session,'deadline fixture');let calls=0,aborted=false
 const provider:Provider={async complete(_messages,signal){calls++;await new Promise<void>((_resolve,reject)=>{
  signal.addEventListener('abort',()=>{aborted=true;setTimeout(()=>reject(signal.reason),25)},{once:true})
 });throw new Error('unreachable')}}
 const sdk=new MemorySDK(root,ConfigSchema.parse({apiKey:'fixture'}),provider,store),internal=sdk as any
 try{
  await internal.prepare();internal.active.set('fixture-token',{session,task:task.id,signal:new AbortController().signal,emit(){}})
  const response=await fetch(internal.base+'/chat/completions',{method:'POST',headers:{authorization:'Bearer fixture-token','x-runweft-timeout-ms':'30'},body:JSON.stringify({messages:[{role:'user',content:'fixture'}]})})
  assert.equal(response.status,502);await response.text();await sdk.close()
  assert.equal(aborted,true);assert.equal(calls,1)
  const row=store.db.prepare('SELECT status,result FROM calls WHERE task_id=?').get(task.id)!
  assert.equal(row.status,'failed');assert.match(String(row.result),/timeout/i)
 }finally{await sdk.close();store.close();await rm(root,{recursive:true,force:true})}
})
