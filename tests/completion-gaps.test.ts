import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, rename } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { SkillCatalog } from '../src/tools/skill-catalog.ts'
import { exportSkill, importArchive } from '../src/tools/skill-archives.ts'
import { probeReadiness } from '../src/execution/readiness.ts'
import { executionRecoveryOptions } from '../src/execution/recovery-options.ts'
import { Store } from '../src/storage.ts'
import { Ledger } from '../src/core/ledger.ts'
import { Registry, defineTool } from '../src/tools/registry.ts'
import { z } from 'zod'
import { ManagedExecution } from '../src/execution/runner.ts'
import { registerSkills } from '../src/tools/skills.ts'

const doc=(name:string)=>`---\nname: ${name}\ndescription: Local test instructions\n---\nRead helper before executing.\n`
const ctx=(cwd:string)=>({cwd,logDirectory:cwd,signal:new AbortController().signal,sessionId:'session-a',taskId:'task-a'})

test('Skill directory/bundle lifecycle preserves originals, enabled state and instruction freshness', async()=>{
 const home=await mkdtemp(path.join(os.tmpdir(),'runweft-skills-full-')),owned=path.join(home,'skills'),external=path.join(home,'source')
 await mkdir(external);await writeFile(path.join(external,'SKILL.md'),doc('helper'));await writeFile(path.join(external,'data.bin'),Buffer.from([0,1,255]))
 const catalog=new SkillCatalog([owned],owned)
 try{
  await catalog.importDirectory(external);await catalog.read('helper');assert.ok(catalog.loaded.has('helper'))
  await assert.rejects(catalog.resource('helper',true,'other-task'),/Read Skill/)
  const bundle=path.join(home,'portable.json');await exportSkill(catalog,'helper',bundle,true)
  const clone=new SkillCatalog([path.join(home,'clone')],path.join(home,'clone'));await importArchive(clone,bundle,home,new AbortController().signal)
  assert.deepEqual(await readFile(path.join(home,'clone/helper/data.bin')),Buffer.from([0,1,255]))
  await catalog.setEnabled('helper',false);await assert.rejects(catalog.read('helper'),/disabled/)
  await catalog.setEnabled('helper',true);await assert.rejects(catalog.resource('helper',true),/Read Skill/)
  await catalog.read('helper');await catalog.save('helper',doc('helper')+'Changed.',{},true);assert.equal(catalog.loaded.has('helper'),false)
  await catalog.read('helper');await writeFile(path.join(owned,'helper/SKILL.md'),doc('helper')+'External edit');await catalog.refresh();assert.equal(catalog.loaded.has('helper'),false)
  const removal=await catalog.remove('helper');assert.equal(catalog.entries.size,0);assert.ok((await readFile(path.join(removal.archivedDirectory,'SKILL.md'),'utf8')).includes('External edit'))
  assert.deepEqual(await readFile(path.join(external,'data.bin')),Buffer.from([0,1,255]))
  const malicious=path.join(home,'bad.json');await writeFile(malicious,JSON.stringify({format:'runweft-skill-v1',files:[{path:'../escape',base64:'eA=='}]}))
  await assert.rejects(importArchive(clone,malicious,home,new AbortController().signal),/relative/)
 }finally{await rm(home,{recursive:true,force:true})}
})

test('readiness never executes target body or imports a requested module; missing and malformed discovery stay distinct',async()=>{
 const context=ctx(process.cwd());let probes=0
 const result=await probeReadiness({program:'node',args:['-e','write-side-effect'],requirements:{pythonModules:['missing'],commands:['ffmpeg'],network:'http',childProcesses:true}},context,async(program)=>{
  probes++;assert.equal(program.program,'python');assert.ok(!program.args.includes('write-side-effect'));assert.ok(program.args[1]!.includes('find_spec'))
  return{ok:true,output:{stdout:JSON.stringify({modules:{missing:false},commands:{node:true,ffmpeg:true}})}}
 })
 assert.equal(probes,1);assert.equal(result.status,'blocked');assert.equal(result.checks.find(c=>c.kind==='network')?.basis,'executor_configuration_not_service_health')
 const malformed=await probeReadiness({program:'node',args:[],requirements:{commands:['missing']}},context,async()=>({ok:true,output:{stdout:'not-json'}}))
 assert.equal(malformed.status,'unchecked')
  const {preparePriorResources}=await import('../src/execution/resources.ts')
  await assert.rejects(preparePriorResources('unused','unused',[],['original-call'],{...context,sessionId:undefined},()=>{}),/session identity/)
})

test('recovery hints keep failed method after unrelated success and never offer replay of unknown effects',async()=>{
 const home=await mkdtemp(path.join(os.tmpdir(),'runweft-methods-')),store=new Store(home),ledger=new Ledger(store),registry=new Registry(),session=store.createSession(home),task=store.task(session,'recovery')
 ledger.initialize(task.id,task.prompt)
 for(const name of ['exec','execution_inspect','operation_inspect','skill_read'])registry.add(defineTool(name,name,z.object({}),async()=>({ok:true,output:{}})))
 const add=(name:string,args:unknown,ok:boolean,unknown=false)=>ledger.observation(task.id,'call','action',name,args,{ok,unknown,output:{}})
 try{
  add('exec',{program:'broken'},false);add('exec',{program:'different'},true)
  const hints=executionRecoveryOptions(ledger,registry,task.id)!;assert.ok(hints.candidates.some(c=>c.tool==='execution_inspect'));assert.equal(hints.subsequentObservationRefs.length,1)
  add('exec',{program:'broken'},true);assert.equal(executionRecoveryOptions(ledger,registry,task.id),null)
  add('exec',{program:'unknown'},false,true);assert.deepEqual(executionRecoveryOptions(ledger,registry,task.id)!.candidates.map(c=>c.tool),['operation_inspect'])
 }finally{store.close();await rm(home,{recursive:true,force:true})}
})

const native=process.platform==='win32'&&process.arch==='x64'
test('native prior resource identity/hash/session checks and external Skill helper run in the same LPAC', {skip:!native},async()=>{
 const home=path.resolve('.local/full-20261208'),work=await mkdtemp(path.join(os.tmpdir(),'runweft-resources-')),skillHome=await mkdtemp(path.join(os.tmpdir(),'runweft-external-skill-'))
 const execution=new ManagedExecution(home),context=ctx(work),registry=new Registry()
 try{
  const first=await execution.run({program:'node',args:['-e','require("fs").writeFileSync("evidence.txt","original-fact")']},{...context,callId:'resource-origin-'+path.basename(work)})
  assert.equal(first.ok,true,JSON.stringify(first));const callId='resource-origin-'+path.basename(work)
  await rm(path.join(work,'evidence.txt'))
  const code='const fs=require("fs"),p=JSON.parse(process.env.RUNWEFT_PRIOR_RESOURCES);const source=Object.values(p)[0];let denied=false;try{fs.writeFileSync(source.work+"/evidence.txt","tamper")}catch{denied=true}fs.writeFileSync("recovered.json",JSON.stringify({text:fs.readFileSync(source.work+"/evidence.txt","utf8"),denied}));'
  const restored=await new ManagedExecution(home).run({program:'node',args:['-e',code],requiredPriorCalls:[callId]},context)
  assert.equal(restored.ok,true,JSON.stringify(restored));assert.deepEqual(JSON.parse(await readFile(path.join(work,'recovered.json'),'utf8')),{text:'original-fact',denied:true})
  await assert.rejects(execution.run({program:'node',args:['-e','require("fs").writeFileSync("should-not-run","")'],requiredPriorCalls:[callId]},{...context,sessionId:'session-other'}),/unavailable/)
  await assert.rejects(readFile(path.join(work,'should-not-run')))
  const originalRoot=(first.output as any).attemptRoot
  await writeFile(path.join(originalRoot,'work/evidence.txt'),'changed')
  await assert.rejects(execution.run({program:'node',args:[],requiredPriorCalls:[callId]},context),/integrity/)
  await rename(path.join(originalRoot,'work'),path.join(originalRoot,'previous-work'));await mkdir(path.join(originalRoot,'work'));await writeFile(path.join(originalRoot,'work/evidence.txt'),'original-fact')
  await assert.rejects(execution.run({program:'node',args:[],requiredPriorCalls:[callId]},context),/identity/)
  const root=path.join(skillHome,'helper');await mkdir(root);await writeFile(path.join(root,'SKILL.md'),doc('helper'))
  await writeFile(path.join(root,'helper.py'),'VALUE="external-helper"')
  await writeFile(path.join(root,'main.py'),'from helper import VALUE\nimport pathlib\npathlib.Path("skill-proof.txt").write_text(VALUE)')
  await registerSkills(registry,[skillHome],{managedRoot:path.join(work,'managed-skills'),execution,home})
  await registry.get('skill_read').execute({name:'helper',file:'SKILL.md'},context)
  const skill=registry.get('skill_run'),args=skill.validate({name:'helper',runtime:'python',script:'main.py',requirements:{pythonModules:['json'],commands:['python']}})
  const output=await skill.execute(args,context);assert.equal(output.ok,true,JSON.stringify(output));assert.equal((output.output as any).lpac,true)
  await assert.rejects(skill.preflight!(args,{...context,taskId:'other-task'}),/Read Skill/)
  assert.equal(await readFile(path.join(work,'skill-proof.txt'),'utf8'),'external-helper')
  const before=await execution.run({program:'node',args:['-e','require("fs").writeFileSync("must-not-start","")'],requirements:{pythonModules:['missing_runweft_fixture']}},context)
  assert.equal(before.ok,false);assert.equal((before.output as any).dispatched,false);await assert.rejects(readFile(path.join(work,'must-not-start')))
 }finally{await rm(work,{recursive:true,force:true});await rm(skillHome,{recursive:true,force:true})}
})

test('native ZIP/TAR Skill import accepts real bundles and rejects traversal and links without changing sources', {skip:!native},async()=>{
 const home=await mkdtemp(path.join(os.tmpdir(),'runweft-archive-')),owned=path.join(home,'skills')
 const {memoryRuntime,runHost}=await import('../src/execution/assets.ts'),runtime=await memoryRuntime(path.resolve('.local/full-20261208'))
 const script=String.raw`import zipfile,tarfile,io,json,sys,pathlib
root=pathlib.Path(sys.argv[1])
with zipfile.ZipFile(root/'valid.zip','w') as z:
 z.writestr('zip-skill/SKILL.md','---\nname: zip-skill\ndescription: zip fixture\n---\nRead me.')
 z.writestr('zip-skill/data.bin',bytes([0,255]))
with tarfile.open(root/'valid.tar.gz','w:gz') as t:
 data=b'---\nname: tar-skill\ndescription: tar fixture\n---\nRead me.'
 info=tarfile.TarInfo('./tar-skill/SKILL.md');info.size=len(data);t.addfile(info,io.BytesIO(data))
with zipfile.ZipFile(root/'traversal.zip','w') as z:z.writestr('../escaped.txt','bad')
with tarfile.open(root/'link.tar','w') as t:
 info=tarfile.TarInfo('link');info.type=tarfile.SYMTYPE;info.linkname='../escaped';t.addfile(info)
`
 try{
  const generated=await runHost(runtime.python,['-I','-B','-c',script,home]);assert.equal(generated.code,0,generated.stderr)
  const catalog=new SkillCatalog([owned],owned)
  await importArchive(catalog,path.join(home,'valid.zip'),path.resolve('.local/full-20261208'),new AbortController().signal)
  await importArchive(catalog,path.join(home,'valid.tar.gz'),path.resolve('.local/full-20261208'),new AbortController().signal)
  assert.deepEqual(await readFile(path.join(owned,'zip-skill/data.bin')),Buffer.from([0,255]));assert.equal(catalog.entries.size,2)
  await assert.rejects(importArchive(catalog,path.join(home,'traversal.zip'),path.resolve('.local/full-20261208'),new AbortController().signal),/archive_path/)
  await assert.rejects(importArchive(catalog,path.join(home,'link.tar'),path.resolve('.local/full-20261208'),new AbortController().signal),/link_or_special/)
  await assert.rejects(readFile(path.join(home,'escaped.txt')))
 }finally{await rm(home,{recursive:true,force:true})}
})

test('runtime preparation lock serializes concurrent independent owners and tolerates release contention',async()=>{
 const home=await mkdtemp(path.join(os.tmpdir(),'runweft-lock-')),file=path.join(home,'prepare.lock'),{withLock}=await import('../src/execution/assets.ts')
 let active=0,max=0,completed=0
 try{await Promise.all(Array.from({length:12},()=>withLock(file,async()=>{active++;max=Math.max(max,active);await new Promise(r=>setTimeout(r,2));active--;completed++})))
  assert.equal(max,1);assert.equal(completed,12)
 }finally{await rm(home,{recursive:true,force:true})}
})
