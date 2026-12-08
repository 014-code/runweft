import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { Store } from '../src/storage.ts'
import { Ledger } from '../src/core/ledger.ts'
import { Registry } from '../src/tools/registry.ts'
import { registerSkills } from '../src/tools/skills.ts'
import { registerJobs } from '../src/tools/jobs.ts'
import { ManagedExecution } from '../src/execution/runner.ts'

test('background Job carries original session/call identity, requirements and task-loaded Skill resources', {skip:process.platform!=='win32'},async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'runweft-job-resources-')),cwd=path.join(root,'work'),source=path.join(root,'source'),home=path.resolve('.local/full-20261208')
 await mkdir(cwd);await mkdir(path.join(source,'job-helper'),{recursive:true})
 const store=new Store(path.join(root,'state')),ledger=new Ledger(store),session=store.createSession(cwd),task=store.task(session,'checkpoint job'),registry=new Registry(),execution=new ManagedExecution(home)
 ledger.initialize(task.id,task.prompt);registry.managedHome=home
 const context={cwd,logDirectory:root,sessionId:session,taskId:task.id,signal:new AbortController().signal,callId:'job-origin-'+task.id}
 try{
  const first=await execution.run({program:'node',args:['-e','require("fs").writeFileSync("original.txt","one-original")']},context);assert.equal(first.ok,true)
  await rm(path.join(cwd,'original.txt'))
  await writeFile(path.join(source,'job-helper/SKILL.md'),'---\nname: job-helper\ndescription: Job resource fixture\n---\nRead original resource once.')
  await writeFile(path.join(source,'job-helper/run.cjs'),'const fs=require("fs"),r=Object.values(JSON.parse(process.env.RUNWEFT_PRIOR_RESOURCES))[0];fs.writeFileSync("job-result.txt",fs.readFileSync(r.work+"/original.txt","utf8"));')
  await registerSkills(registry,[source],{managedRoot:path.join(root,'owned'),execution,home});registerJobs(registry,store,ledger)
  await registry.get('skill_read').execute({name:'job-helper'},context)
  const start=registry.get('exec_start'),args=start.validate({program:'node',args:['@skill/job-helper/run.cjs'],skills:['job-helper'],requiredPriorCalls:[context.callId],requirements:{commands:['node'],childProcesses:true}})
  await start.preflight!(args,context)
  const started=await start.execute(args,{...context,callId:'job-start-'+task.id}),jobId=(started.output as any).jobId
  let result:any
  for(let i=0;i<10;i++){result=await registry.get('exec_poll').execute({jobId,waitMs:30000},context);if(!['starting','running'].includes(result.output.status))break}
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.output.lpac,true);assert.equal(await readFile(path.join(cwd,'job-result.txt'),'utf8'),'one-original')
  const inspected=await execution.inspect({...context,callId:'job-start-'+task.id});assert.equal(inspected.executionEnded,true)
  await registry.get('skill_enabled').execute({name:'job-helper',enabled:false},context)
  await assert.rejects(start.preflight!(args,context),/disabled/)
 }finally{await registry.get('exec_stop').execute({jobId:ledger.records(task.id,'job')[0]?.id},context).catch(()=>{});store.close();await rm(root,{recursive:true,force:true})}
})

test('older background records without new optional fields still prevent duplicate dispatch',async()=>{
 const home=await mkdtemp(path.join(os.tmpdir(),'runweft-legacy-job-')),store=new Store(home),ledger=new Ledger(store),registry=new Registry(),session=store.createSession(home),task=store.task(session,'legacy running job')
 ledger.initialize(task.id,task.prompt);registerJobs(registry,store,ledger)
 const root=path.join(home,'original');await mkdir(root);await writeFile(path.join(root,'status.json'),JSON.stringify({status:'running'}));await writeFile(path.join(root,'stdout.log'),'');await writeFile(path.join(root,'stderr.log'),'')
 const id=ledger.append(task.id,'job',{root,args:{program:'node',args:[]}})
 try{
  const tool=registry.get('exec_start'),args=tool.validate({program:'node',args:[]}),result=await tool.execute(args,{cwd:home,logDirectory:home,sessionId:session,taskId:task.id,signal:new AbortController().signal})
  assert.equal(result.ok,false);assert.equal((result.output as any).originalJobId,id);assert.equal(ledger.records(task.id,'job').length,1)
 }finally{store.close();await rm(home,{recursive:true,force:true})}
})
