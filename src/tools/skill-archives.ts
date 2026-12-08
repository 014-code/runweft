import { mkdir, readFile, writeFile, rm, readdir, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { SkillCatalog, relativeFile } from './skill-catalog.ts'
import { copyVerifiedTree } from '../execution/resources.ts'
import { memoryRuntime, runHost, validateInventory } from '../execution/assets.ts'

const EXTRACT = String.raw`
import sys,json,pathlib,zipfile,tarfile
spec=json.loads(sys.stdin.read());root=pathlib.Path(spec['target']).resolve();source=spec['source'];total=0;seen=set()
def put(name,data,size):
 global total
 name=name.rstrip('/')
 while name.startswith('./'):name=name[2:]
 if not name:return
 parts=name.split('/')
 if name.startswith('/') or '\\' in name or ':' in name or any(p in ('','..','.') for p in parts):raise ValueError('invalid_archive_path')
 key=name.casefold()
 if key in seen:raise ValueError('duplicate_archive_path')
 seen.add(key);total+=size
 if total>50*1024*1024 or len(seen)>2000:raise ValueError('archive_limits')
 target=root.joinpath(*parts);target.parent.mkdir(parents=True,exist_ok=True)
 with target.open('xb') as output:
  remaining=size
  while remaining:
   chunk=data.read(min(1024*1024,remaining))
   if not chunk:raise ValueError('archive_truncated')
   output.write(chunk);remaining-=len(chunk)
if zipfile.is_zipfile(source):
 with zipfile.ZipFile(source) as archive:
  for item in archive.infolist():
   if item.is_dir():continue
   mode=item.external_attr>>16
   if mode&0o170000 not in (0,0o100000):raise ValueError('archive_link_or_special')
   with archive.open(item) as data:put(item.filename,data,item.file_size)
else:
 with tarfile.open(source,'r:*') as archive:
  for item in archive:
   if item.isdir():continue
   if not item.isfile():raise ValueError('archive_link_or_special')
   with archive.extractfile(item) as data:put(item.name,data,item.size)
print('extracted')
`
export async function importArchive(catalog: SkillCatalog, archive: string, home: string, signal: AbortSignal) {
  catalog.policy?.assertPath(archive)
  if ((await stat(archive)).size > 80 * 1024 * 1024) throw new Error('Skill archive exceeds 80 MiB input limit')
  if (!catalog.managedRoot) throw new Error('Skill management unavailable')
  const root = path.join(catalog.managedRoot, `.archive-${randomUUID()}`)
  await mkdir(root, { recursive: true })
  try {
    if (archive.endsWith('.json')) {
      const bundle = JSON.parse(await readFile(archive, 'utf8'))
      if (bundle.format !== 'runweft-skill-v1' || !Array.isArray(bundle.files) || bundle.files.length > 2000) throw new Error('Invalid Skill bundle')
      let bytes = 0
      for (const item of bundle.files) {
        const name = relativeFile(item.path), file = path.join(root, name), data = Buffer.from(item.base64, 'base64')
        bytes += data.length; if (bytes > 50 * 1024 * 1024) throw new Error('Skill bundle exceeds 50 MiB')
        await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, data, { flag: 'wx' })
      }
    } else {
      const runtime = await memoryRuntime(home, signal), result = await runHost(runtime.python, ['-I', '-B', '-c', EXTRACT],
        { input: JSON.stringify({ source: archive, target: root }), signal, env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR } })
      signal.throwIfAborted(); if (result.code) throw new Error(`Skill archive rejected: ${result.stderr.slice(-1500)}`)
    }
    let source = root
    if (!existsSync(path.join(source, 'SKILL.md'))) {
      const children = await readdir(root, { withFileTypes: true })
      if (children.length !== 1 || !children[0]!.isDirectory()) throw new Error('Archive must contain one Skill root')
      source = path.join(root, children[0]!.name)
    }
    return await catalog.importDirectory(source)
  } finally { await rm(root, { recursive: true, force: true }) }
}
export async function exportSkill(catalog: SkillCatalog, name: string, destination: string, bundle = false) {
  catalog.policy?.assertPath(destination, true)
  if (existsSync(destination)) throw new Error('Export destination already exists')
  const resource = await catalog.resource(name)
  if (!bundle) { await copyVerifiedTree(resource.directory, destination, resource.files); return { name, directory: destination, files: Object.keys(resource.files) } }
  const files = await Promise.all(Object.keys(resource.files).map(async relative => ({ path: relative, base64: (await readFile(path.join(resource.directory, relative))).toString('base64') })))
  await validateInventory(resource.directory, resource.files)
  await mkdir(path.dirname(destination), { recursive: true })
  await writeFile(destination, JSON.stringify({ format: 'runweft-skill-v1', files }), { flag: 'wx' })
  return { name, archive: destination, hashes: resource.files }
}
