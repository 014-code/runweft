import { lstat, realpath, readFile, readdir, mkdir, copyFile, writeFile, chmod } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { ToolContext } from '../contracts.ts'
import { inventory, validateInventory, hashFile } from './assets.ts'

type Identity = { device: string; inode: string }
export async function directoryIdentity(directory: string): Promise<Identity> {
  const info = await lstat(directory, { bigint: true })
  if (!info.isDirectory() || info.isSymbolicLink() || path.resolve(await realpath(directory)).toLowerCase() !== path.resolve(directory).toLowerCase()) throw new Error('original_directory_changed')
  return { device: String(info.dev), inode: String(info.ino) }
}
export type SkillResource = { name: string; directory: string; files: Record<string, string> }
export async function copyVerifiedTree(source: string, destination: string, files: Record<string, string>, guard: (file: string) => void = () => {}, readOnly = false) {
  if (Object.values(files).some(hash => !/^[a-f0-9]{64}$/.test(hash))) throw new Error('Execution resource links are not accepted')
  await validateInventory(source, files)
  for (const [relative, hash] of Object.entries(files)) {
    const file = path.resolve(source, relative), target = path.resolve(destination, relative)
    if (path.relative(source, file).startsWith('..') || path.relative(destination, target).startsWith('..')) throw new Error('Resource escapes root')
    const info = await lstat(file)
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error('Resource link rejected')
    guard(file); await mkdir(path.dirname(target), { recursive: true }); await copyFile(file, target)
    if (await hashFile(target) !== hash) throw new Error('Resource changed during copy')
    if (readOnly && process.platform !== 'win32') await chmod(target, 0o400)
  }
  await validateInventory(source, files)
}
export async function sealResources(root: string, identities: Record<string, Identity>) {
  const work = path.join(root, 'work')
  if (JSON.stringify(await directoryIdentity(work)) !== JSON.stringify(identities.work)) throw new Error('Execution directory replaced')
  const files = await inventory(work)
  await writeFile(path.join(root, 'control/resources.json'), JSON.stringify({ identities, files }))
}
export async function preparePriorResources(home: string, targetRoot: string, callIds: string[], required: string[], context: ToolContext, guard: (file: string) => void) {
  const entries: Record<string, any> = {}, attempts = path.join(home, 'attempts')
  if ((callIds.length || required.length) && !context.sessionId) throw new Error('Prior resources need the original session identity')
  for (const callId of new Set([...callIds, ...required])) {
    context.signal.throwIfAborted()
    entries[callId] = { available: false, reason: 'original_receipt_unavailable' }
    for (const id of existsSync(attempts) ? await readdir(attempts) : []) {
      const root = path.join(attempts, id)
      let request: any
      try { request = JSON.parse(await readFile(path.join(root, 'control/request.json'), 'utf8')) } catch { continue }
      if (request.operation?.callId !== callId || request.operation?.sessionId !== context.sessionId) continue
      try {
        const execution = JSON.parse(await readFile(path.join(root, 'control/execution.json'), 'utf8'))
        if (!execution.process_tree_exited) throw new Error('original_execution_end_unknown')
        const resource = JSON.parse(await readFile(path.join(root, 'control/resources.json'), 'utf8')), work = path.join(root, 'work')
        if (JSON.stringify(resource.identities) !== JSON.stringify(request.resources) || JSON.stringify(await directoryIdentity(work)) !== JSON.stringify(request.resources.work)) throw new Error('original_directory_identity_changed')
        const key = createHash('sha256').update(callId).digest('hex'), destination = path.join(targetRoot, 'inputs/prior', key)
        await copyVerifiedTree(work, destination, resource.files, file => guard(path.join(request.sourceCwd, path.relative(work, file))), true)
        entries[callId] = { available: true, work: destination, originalAttempt: id, sourceCallId: callId,
          receiptHash: await hashFile(path.join(root, 'control/execution.json')), readOnlyCopy: true }
      } catch (error) { entries[callId] = { available: false, reason: String(error) } }
      break
    }
  }
  for (const id of required) if (!entries[id]?.available) throw new Error(`Required original execution resource unavailable: ${id}: ${entries[id]?.reason}; body not started`)
  return entries
}
