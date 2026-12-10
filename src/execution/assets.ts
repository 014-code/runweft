import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, rename, open, lstat, readdir, readlink } from 'node:fs/promises'
import { createReadStream, existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

export const packageRoot = fileURLToPath(new URL('../../', import.meta.url))
export async function hashFile(file: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}
export async function runHost(program: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal; input?: string } = {}) {
  options.signal?.throwIfAborted()
  return new Promise<{ stdout: string; stderr: string; code: number }>((resolve, reject) => {
    const child = spawn(program, args, { cwd: options.cwd, env: options.env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    child.stdout.on('data', chunk => { stdout = (stdout + chunk.toString()).slice(-200000) })
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-200000) })
    const cancel = () => child.kill()
    options.signal?.addEventListener('abort', cancel, { once: true })
    child.on('error', reject)
    child.on('close', code => {
      options.signal?.removeEventListener('abort', cancel)
      resolve({ stdout, stderr, code: code ?? 1 })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(options.input ?? '')
  })
}
export async function inventory(root: string, directory = root, result: Record<string, string> = {}) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name), relative = path.relative(root, file).split(path.sep).join('/')
    if (entry.isSymbolicLink()) result[relative] = `link:${await readlink(file)}`
    else if (entry.isDirectory()) await inventory(root, file, result)
    else result[relative] = await hashFile(file)
  }
  return result
}
export async function validateInventory(root: string, files: Record<string, string>) {
  for (const [relative, hash] of Object.entries(files)) {
    const file = path.resolve(root, relative), rel = path.relative(root, file)
    if (path.isAbsolute(rel) || rel.startsWith('..')) throw new Error('Runtime manifest escapes root')
    const actual = hash.startsWith('link:') ? `link:${await readlink(file)}` : await hashFile(file)
    if (actual !== hash) throw new Error(`Managed runtime integrity failed: ${relative}`)
  }
}
export async function withLock<T>(file: string, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  await mkdir(path.dirname(file), { recursive: true })
  let lock
  for (;;) {
    signal?.throwIfAborted()
    try { lock = await open(file, 'wx'); await lock.writeFile(String(process.pid)); break }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      let pid: number
      try { pid = Number(await readFile(file, 'utf8')) }
      catch (readError) { if ((readError as NodeJS.ErrnoException).code === 'ENOENT') continue; throw readError }
      // A creator has opened the lock but may not have written its PID yet.
      if (!Number.isInteger(pid) || pid <= 0) { await delay(100, undefined, { signal }); continue }
      try { process.kill(pid, 0) } catch (probe) {
        if ((probe as NodeJS.ErrnoException).code === 'ESRCH') {
          try { await (await import('node:fs/promises')).unlink(file) }
          catch (unlinkError) { if ((unlinkError as NodeJS.ErrnoException).code !== 'ENOENT') throw unlinkError }
          continue
        }
      }
      await delay(100, undefined, { signal }); continue
    }
  }
  try { return await operation() } finally { await lock.close(); await (await import('node:fs/promises')).unlink(file) }
}
export async function memoryRuntime(root: string, signal?: AbortSignal) {
  if (process.platform === 'linux') {
    // Server setup installs the same SDK dependencies in a trusted host venv.
    // Never execute an interpreter supplied from a task workspace.
    const python = process.env.RUNWEFT_MEMORY_PYTHON ?? '/opt/runweft-memory/bin/python3'
    if (!path.isAbsolute(python) || !existsSync(python)) throw new Error('Linux memory runtime unavailable; install deploy/memory-requirements.txt into /opt/runweft-memory')
    const probe = await runHost(python, ['-I', '-B', '-c', 'import mem0,qdrant_client,portalocker;print("ready")'], { signal })
    if (probe.code || !probe.stdout.includes('ready')) throw new Error('Linux memory runtime imports failed')
    return { python, root: path.dirname(path.dirname(python)) }
  }
  const lock = JSON.parse(await readFile(path.join(packageRoot, 'vendor/memory/runtime-lock.json'), 'utf8'))
  const artifact = lock.platforms[`${process.platform}-${process.arch}`] as { url: string; bytes: number; sha256: string } | undefined
  if (!artifact) throw new Error(`No pinned memory runtime for ${process.platform}-${process.arch}; original distribution only supports Windows x64 and macOS arm64`)
  return supplyArtifact(root, await packagedArtifact('memory', artifact), signal, true)
}
export async function mediaRuntime(root: string, signal?: AbortSignal) {
  const lock = JSON.parse(await readFile(path.join(packageRoot, 'vendor/media-runtime-lock.json'), 'utf8'))
  const artifact = lock[`${process.platform}-${process.arch}`]
  if (!artifact) throw new Error('No pinned media runtime for this platform')
  return supplyArtifact(root, await packagedArtifact('media', artifact), signal, false)
}
async function packagedArtifact(kind: string, upstream: { url: string; sha256: string; bytes: number }) {
  const file = path.join(packageRoot, 'vendor/bundled-runtime-lock.json')
  if (!existsSync(file)) return upstream
  const entry = JSON.parse(await readFile(file, 'utf8'))[`${process.platform}-${process.arch}`]?.[kind]
  return entry ? { ...upstream, ...entry } : upstream
}
async function supplyArtifact(root: string, artifact: { url: string; sha256: string; bytes: number }, signal: AbortSignal | undefined, memory: boolean) {
  const cache = path.join(root, 'runtimes'), destination = path.join(cache, artifact.sha256), manifest = path.join(cache, `${artifact.sha256}.json`)
  const python = path.join(destination, 'runtime', process.platform === 'win32' ? 'python.exe' : 'bin/python3')
  return withLock(path.join(cache, 'prepare.lock'), async () => {
    if (existsSync(manifest)) {
      await validateInventory(destination, JSON.parse(await readFile(manifest, 'utf8')))
      return { root: destination, python }
    }
    const archive = path.join(cache, `${artifact.sha256}.tar.gz`)
    if (!existsSync(archive) || await hashFile(archive) !== artifact.sha256) {
      const bundled = path.join(packageRoot, 'vendor/archives', `${artifact.sha256}.tar.gz`)
      if (existsSync(bundled)) await (await import('node:fs/promises')).copyFile(bundled, archive)
      else {
        const response = await fetch(artifact.url, { signal })
        if (!response.ok || !response.body) throw new Error(`Pinned runtime download failed: HTTP ${response.status}`)
        const temporary = `${archive}.${randomUUID()}.tmp`, output = await open(temporary, 'wx')
        const reader = response.body.getReader()
        try { for (;;) { const { value, done } = await reader.read(); if (done) break; await output.write(value) } } finally { reader.releaseLock(); await output.close() }
        if ((await lstat(temporary)).size !== artifact.bytes || await hashFile(temporary) !== artifact.sha256) throw new Error('Runtime archive size/hash mismatch')
        await rename(temporary, archive)
      }
    }
    if (await hashFile(archive) !== artifact.sha256) throw new Error('Bundled runtime hash mismatch')
    const listing = await runHost('tar', ['-tf', archive], { signal })
    if (listing.code || listing.stdout.split(/\r?\n/).some(name => path.isAbsolute(name) || name.split(/[\\/]/).includes('..'))) throw new Error('Runtime archive path invalid')
    await mkdir(destination, { recursive: true })
    const extracted = await runHost('tar', ['-xf', archive, '-C', destination], { signal })
    if (extracted.code) throw new Error(`Runtime extraction failed: ${extracted.stderr}`)
    if (memory) {
      const probe = await runHost(python, ['-I', '-B', '-c', 'import mem0,qdrant_client,portalocker;print("ready")'], { signal })
      if (probe.code || !probe.stdout.includes('ready')) throw new Error(`Managed memory runtime failed native import: ${probe.stderr}`)
    }
    await writeFile(manifest, JSON.stringify(await inventory(destination)))
    return { root: destination, python }
  }, signal)
}
