import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,rename,stat,writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {ServiceState} from '../src/server/state.ts'
import {PersonalService} from '../src/server/service.ts'
import {cloudAgent} from '../src/server/host.ts'
import {ConfigSchema} from '../src/config.ts'
import {backupServer,restoreServer} from '../src/server/backup.ts'
import {docker} from '../src/server/docker.ts'
import {serve} from '../src/server/main.ts'
import {Ledger} from '../src/core/ledger.ts'
const config=ConfigSchema.parse({memory:false,apiKey:'fixture-key'})
async function setup(){const root=await mkdtemp(path.join(os.tmpdir(),'runweft-extensions-'));const service=new PersonalService({root,config,image:'runweft-worker:local'});const session=randomUUID();await service.session(session,'Extensions');return {root,service,session}}

test('cold backup refuses active owner, verifies files and restores original state without overwriting',async()=>{
 const f=await setup(),parent=await mkdtemp(path.join(os.tmpdir(),'runweft-backup-')),backup=path.join(parent,'backup')
 await assert.rejects(backupServer(f.root,backup),/Stop the service/)
 const cwd=f.service.state.store.session(f.session).cwd;await writeFile(path.join(cwd,'note.txt'),'original file')
 const task=f.service.state.store.task(f.session,'Recovered execution'),call=f.service.state.store.beginCall(task.id,'tool','exec',{})
 f.service.state.store.endCall(call,'unknown',{unknown:true,output:{}})
 const ledger=new Ledger(f.service.state.store);ledger.append(task.id,'resolution',{callId:call,conclusion:'committed',evidence:[]})
 await f.service.close();await backupServer(f.root,backup)
 if(process.platform!=='win32')assert.equal((await stat(backup)).mode&0o777,0o700)
 await assert.rejects(restoreServer(backup,f.root),/EEXIST/)
 await rename(f.root,f.root+'-retained-original');await restoreServer(backup,f.root)
 if(process.platform!=='win32')assert.equal((await stat(f.root)).mode&0o777,0o700)
 const recovered=new ServiceState(f.root)
 try{assert.equal(await readFile(path.join(recovered.store.session(f.session).cwd,'note.txt'),'utf8'),'original file')}finally{recovered.close()}
 await writeFile(path.join(backup,'workspaces',f.session,'note.txt'),'tampered')
 await assert.rejects(restoreServer(backup,f.root),/checksum/)
})

test('cloud host exposes configured stdio MCP through the existing SDK and memory tools when enabled',async()=>{
 const f=await setup(),agent=cloudAgent(f.service.state,ConfigSchema.parse({apiKey:'fixture-key',memory:true,mcpServers:{fixture:{command:process.execPath,args:[path.resolve('tests/fixtures/mcp-server.mjs')]}}}),f.session,'unused',()=>{})
 try{await agent.prepare();assert.ok(agent.options.registry.tools.has('memory_recall'));assert.ok(agent.options.registry.tools.has('memory_history'))
 const tool=agent.options.registry.get('mcp.fixture.double'),result=await tool.execute(tool.validate({value:21}),{cwd:f.root,signal:new AbortController().signal})
 assert.equal(result.ok,true);assert.equal((result.output as any).content[0].text,'42')
 await assert.rejects(agent.options.registry.get('write_file').execute({path:path.join(f.root,'skills/escape.txt'),text:'forbidden',overwrite:false},{cwd:f.root,signal:new AbortController().signal}),/Permission denied/)
 }finally{await agent.close();await f.service.close()}
})

test('cloud Skill uses the same catalog and executes a read-only resource in Docker with live logs', {skip:process.env.RUNWEFT_DOCKER_TEST!=='1'},async()=>{
 const f=await setup(),events:any[]=[],cwd=f.service.state.store.session(f.session).cwd
 let release:Promise<void>|undefined
 const agent=cloudAgent(f.service.state,config,f.session,'runweft-worker:local',event=>{
  events.push(event)
  if(event.type==='tool.log'&&String(event.data.text).includes('starting'))release??=writeFile(path.join(cwd,'release-worker'),'continue')
 })
 const context={cwd:f.service.state.store.session(f.session).cwd,sessionId:f.session,taskId:'test-task',callId:randomUUID(),signal:new AbortController().signal,logDirectory:''}
 try{await agent.prepare();const registry=agent.options.registry
 const save=registry.get('skill_save');await save.execute(save.validate({name:'report',document:'---\nname: report\ndescription: Write a report\n---\nRun scripts/report.py',files:{'scripts/report.py':'from pathlib import Path\nimport time\nprint("starting",flush=True)\ndeadline=time.monotonic()+30\nwhile not Path("release-worker").exists() and time.monotonic()<deadline:\n time.sleep(0.05)\nassert Path("release-worker").exists(), "Live starting log was not observed"\nPath("report.txt").write_text("skill result",encoding="utf-8")\nprint("finished",flush=True)'}}),context)
 const run=registry.get('skill_run'),args=run.validate({name:'report',script:'scripts/report.py',runtime:'python'})
 await assert.rejects(run.preflight!(args,context),/Read Skill instructions/)
 await registry.get('skill_read').execute({name:'report',file:'SKILL.md'},context)
 const result=await run.execute(args,context);await release;assert.equal(result.ok,true);assert.equal(await readFile(path.join(context.cwd,'report.txt'),'utf8'),'skill result')
 assert.ok(events.some(event=>event.type==='tool.log'&&event.data.text.includes('starting')&&!event.data.text.includes('finished')))
 assert.ok(events.some(event=>event.data.text?.includes('finished')))
 }finally{await docker(['rm','-f',`rw-${context.callId}`]).catch(()=>{});await agent.close();await f.service.close()}
})

test('rotating the real server credential rejects the old token', {skip:process.env.RUNWEFT_DOCKER_TEST!=='1'},async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'runweft-rotate-')),settings=await mkdtemp(path.join(os.tmpdir(),'runweft-settings-'))
 await writeFile(path.join(settings,'config.json'),JSON.stringify({apiKey:'fixture-key',memory:false}))
 const previous={home:process.env.RUNWEFT_HOME,token:process.env.RUNWEFT_ACCESS_TOKEN}
 process.env.RUNWEFT_HOME=settings;delete process.env.RUNWEFT_ACCESS_TOKEN
 let host:Awaited<ReturnType<typeof serve>>|undefined
 try{
  host=await serve({root,port:0});const first=(await readFile(path.join(root,'access-token'),'utf8')).trim();await host.close()
  host=await serve({root,port:0,rotate:true});const second=(await readFile(path.join(root,'access-token'),'utf8')).trim();assert.notEqual(first,second)
  const endpoint=`http://127.0.0.1:${(host.server.address() as any).port}/v1/sessions`
  assert.equal((await fetch(endpoint,{headers:{Authorization:`Bearer ${first}`}})).status,401)
  assert.equal((await fetch(endpoint,{headers:{Authorization:`Bearer ${second}`}})).status,200)
 }finally{await host?.close();if(previous.home===undefined)delete process.env.RUNWEFT_HOME;else process.env.RUNWEFT_HOME=previous.home;if(previous.token===undefined)delete process.env.RUNWEFT_ACCESS_TOKEN;else process.env.RUNWEFT_ACCESS_TOKEN=previous.token}
})
