import { cp, mkdir, readFile, writeFile, realpath, readdir, lstat, copyFile, rename } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { memoryRuntime, mediaRuntime, hashFile, inventory, validateInventory, runHost, withLock } from './assets.ts'
import { PREPARE_RUNTIME_ACL } from './windows-host.ts'
import { nodePipesBinary, nodePipesBinarySha256 } from './node-pipes-binary.ts'

export type Environment = { root: string; python: string; supervisorPython: string; node: string; npm?: string; capability: string; id: string; bin: string; nodeOptions?: string }
export class Environments {
  readonly home: string
  private pending?: Promise<Environment>
  constructor(home: string) { this.home = home }
  prepare(signal?: AbortSignal) { return this.pending ??= this.build(signal).catch(error => { this.pending = undefined; throw error }) }
  private async build(signal?: AbortSignal): Promise<Environment> {
    const supplied = await memoryRuntime(this.home, signal), media = await mediaRuntime(this.home, signal)
    const nodeHash = await hashFile(process.execPath)
    const id = createHash('sha256').update(JSON.stringify({ python: path.basename(supplied.root), media: path.basename(media.root), nodeHash, nodePipesBinarySha256, format: 4 })).digest('hex').slice(0, 24)
    const parent = path.join(this.home, 'environments'), root = path.join(parent, id), receipt = path.join(parent, `${id}.json`)
    const capability = `Runweft.RuntimeRead.${id}`
    const descriptor = { id, root, node: path.join(root, process.platform === 'win32' ? 'node.exe' : 'node'),
      python: path.join(root, 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3'), supervisorPython: supplied.python,
      npm: path.join(root, 'npm/bin/npm-cli.js'), capability, bin: path.join(root, 'bin'),
      nodeOptions: process.platform === 'win32' ? `--preserve-symlinks --preserve-symlinks-main --require ${JSON.stringify(path.join(root, 'node-lpac.cjs'))}` : undefined }
    return withLock(path.join(parent, 'publish.lock'), async () => {
      if (existsSync(receipt)) {
        await validateInventory(root, JSON.parse(await readFile(receipt, 'utf8')).files)
        return descriptor
      }
      const temporary = `${root}.${randomUUID()}`
      await mkdir(temporary, { recursive: true })
      await copyFile(process.execPath, path.join(temporary, path.basename(descriptor.node)))
      if (process.platform === 'win32') {
        if (createHash('sha256').update(nodePipesBinary).digest('hex') !== nodePipesBinarySha256) throw new Error('Source-built Node LPAC adapter hash mismatch')
        await writeFile(path.join(temporary, 'node-lpac-pipes.node'), nodePipesBinary)
        await writeFile(path.join(temporary, 'node-lpac.cjs'), 'require("./node-lpac-pipes.node");if(process.env.TMPDIR)process.env.TEMP=process.env.TMP=process.env.TMPDIR;')
      }
      const candidates = [path.join(path.dirname(process.execPath), 'node_modules/npm'), path.join(path.dirname(process.execPath), '../lib/node_modules/npm')]
      const npm = candidates.find(candidate => existsSync(path.join(candidate, 'bin/npm-cli.js')))
      if (npm) await cp(npm, path.join(temporary, 'npm'), { recursive: true })
      const locateBin = async (directory: string, depth = 0): Promise<string | undefined> => {
        if (existsSync(path.join(directory, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'))) return directory
        if (depth > 3) return
        for (const entry of await readdir(directory, { withFileTypes: true })) if (entry.isDirectory()) {
          const found = await locateBin(path.join(directory, entry.name), depth + 1); if (found) return found
        }
      }
      const bin = await locateBin(media.root)
      if (!bin) throw new Error('Pinned media artifact lacks FFmpeg tools')
      await cp(path.join(path.dirname(bin), 'runtime'), path.join(temporary, 'python'), { recursive: true,
        filter: source => !['__pycache__', 'site-packages', 'tcl'].includes(path.basename(source)) })
      await cp(bin, path.join(temporary, 'bin'), { recursive: true })
      await rename(temporary, root)
      if (process.platform === 'win32') {
        const script = path.join(parent, `${id}.prepare.py`); await writeFile(script, PREPARE_RUNTIME_ACL)
        const prepared = await runHost(supplied.python, ['-I', '-B', script], { input: JSON.stringify({ root, capability }), signal })
        if (prepared.code) throw new Error(`Read-only environment publication failed: ${prepared.stderr}`)
      }
      await writeFile(receipt, JSON.stringify({ id, nodeHash, files: await inventory(root) }))
      return descriptor
    }, signal)
  }
  async lease(environment: Environment) {
    const directory = path.join(this.home, 'leases'); await mkdir(directory, { recursive: true })
    const file = path.join(directory, `${environment.id}-${randomUUID()}.json`)
    await writeFile(file, JSON.stringify({ version: environment.id, pid: process.pid, startedAt: new Date().toISOString() }))
    return { file, async release() { await (await import('node:fs/promises')).unlink(file) } }
  }
}
