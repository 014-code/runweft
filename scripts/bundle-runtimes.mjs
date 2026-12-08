import {copyFile,mkdir,readFile,writeFile,readdir,stat,unlink} from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {memoryRuntime,mediaRuntime,hashFile,runHost} from '../dist/execution/assets.js'
const root=fileURLToPath(new URL('../',import.meta.url)),home=process.env.RUNWEFT_HOME??path.join(root,'.local','package-runtime')
const preparedMemory=await memoryRuntime(home),preparedMedia=await mediaRuntime(home)
const memory=JSON.parse(await readFile(path.join(root,'vendor/memory/runtime-lock.json'),'utf8')).platforms[`${process.platform}-${process.arch}`]
const media=JSON.parse(await readFile(path.join(root,'vendor/media-runtime-lock.json'),'utf8'))[`${process.platform}-${process.arch}`]
await mkdir(path.join(root,'vendor/archives'),{recursive:true})
const archives=path.join(root,'vendor/archives')
await copyFile(path.join(home,'runtimes',memory.sha256+'.tar.gz'),path.join(archives,memory.sha256+'.tar.gz'))
let mediaRoot=preparedMedia.root
if(!(await readdir(mediaRoot)).includes('bin'))mediaRoot=path.join(mediaRoot,(await readdir(mediaRoot)).find(name=>name.startsWith('media-understanding-')))
const reduced=path.join(archives,'media-generic.tmp.tar.gz')
const packed=await runHost('tar',['-czf',reduced,'-C',mediaRoot,'runtime','bin','licenses'])
if(packed.code)throw new Error('Generic runtime packing failed: '+packed.stderr)
const mediaHash=await hashFile(reduced),bytes=(await stat(reduced)).size
await copyFile(reduced,path.join(archives,mediaHash+'.tar.gz'))
await(await import('node:fs/promises')).unlink(reduced)
const receipt={[`${process.platform}-${process.arch}`]:{memory,media:{sha256:mediaHash,bytes,upstreamSha256:media.sha256}}}
await writeFile(path.join(root,'vendor/bundled-runtime-lock.json'),JSON.stringify(receipt,null,2))
// Only generated content-addressed archives in this package's own directory.
for(const name of await readdir(archives))if(/^[a-f0-9]{64}\.tar\.gz$/.test(name)&&![memory.sha256+'.tar.gz',mediaHash+'.tar.gz'].includes(name))await unlink(path.join(archives,name))
console.log('Bundled current-platform pinned runtime archives. No credentials/config/session data copied.')
