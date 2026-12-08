import { mkdir, copyFile, readFile, writeFile, cp, lstat } from 'node:fs/promises'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import { ManagedExecution } from './runner.ts'
import { hashFile, inventory, validateInventory, runHost, withLock } from './assets.ts'
import { PREPARE_RUNTIME_ACL } from './windows-host.ts'
import type { ToolContext } from '../contracts.ts'

// Lock identity and exact files, not a mutable global pip/npm installation.
export async function prepareDependencies(execution: ManagedExecution, language: 'python' | 'node', lockFile: string, context: ToolContext) {
  execution.policy?.assertPath(lockFile)
  const lock = await readFile(lockFile, 'utf8'), hash = await hashFile(lockFile), environment = await execution.environments.prepare(context.signal)
  const id = `${language}-${createHash('sha256').update(`${environment.id}:${hash}`).digest('hex')}`, parent = path.join(execution.environments.home, 'dependencies'), root = path.join(parent, id)
  const receipt = path.join(parent, `${id}.json`), capability = environment.capability
  return withLock(path.join(parent, `${id}.lock`), async () => {
    if (existsSync(receipt)) {
      const result = JSON.parse(await readFile(receipt, 'utf8')); await validateInventory(root, result.files)
      return { ...result, reused: true }
    }
    const work = path.join(parent, `.install-${randomUUID()}`); await mkdir(work, { recursive: true })
    let args: string[], program: string
    if (language === 'python') {
      const entries = lock.split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith('#'))
      if (!entries.length || entries.some(line => !/^[a-zA-Z0-9_.-]+==[^\s]+\s+--hash=sha256:[a-f0-9]{64}(?:\s+--hash=sha256:[a-f0-9]{64})*\s*$/.test(line)))
        throw new Error('Python dependencies require one exact package==version with SHA256 hashes per line; no URLs/editable/unbounded requirements')
      await writeFile(path.join(work, 'requirements.lock'), lock)
      program = 'python'; args = ['-m', 'pip', 'install', '--require-hashes', '--only-binary=:all:', '--no-compile', '--disable-pip-version-check', '-r', 'requirements.lock', '--target', 'packages']
    } else {
      const parsed = JSON.parse(lock)
      if (parsed.lockfileVersion !== 3 || !parsed.packages?.['']) throw new Error('Node environment requires package-lock v3')
      for (const [name, item] of Object.entries(parsed.packages) as [string, any][]) {
        if (!name) continue
        if (!item.integrity || !/^https:/.test(item.resolved ?? '') || item.link) throw new Error('Each locked npm dependency needs an HTTPS artifact and integrity; local links are not accepted')
      }
      const declared = parsed.packages['']
      await writeFile(path.join(work, 'package-lock.json'), lock)
      await writeFile(path.join(work, 'package.json'), JSON.stringify({ name: declared.name ?? 'runweft-locked-environment', version: declared.version ?? '1.0.0',
        dependencies: declared.dependencies, devDependencies: declared.devDependencies, optionalDependencies: declared.optionalDependencies }))
      program = 'npm'; args = ['ci', '--no-audit', '--no-fund']
    }
    // Acquisition and installation run with the same Windows LPAC/Job as code.
    // The trusted preparer never imports an installed package.
    const installer = new ManagedExecution(execution.environments.home)
    const result = await installer.run({ program, args, timeoutMs: 600000 }, { ...context, cwd: work })
    if (!result.ok) throw Object.assign(new Error('Locked dependency installation failed; original attempt/logs retained'), { result })
    await mkdir(root, { recursive: true })
    const source = path.join((result.output as any).attemptRoot, 'work', language === 'python' ? 'packages' : 'node_modules')
    if (!(await lstat(source)).isDirectory()) throw new Error('Installer returned no package directory')
    await cp(source, path.join(root, 'packages'), { recursive: true, filter: file => !file.includes('__pycache__') })
    // Private sources only. No arbitrary original application DACL is changed.
    if (process.platform === 'win32') {
      const script = path.join(parent, `${id}.acl.py`); await writeFile(script, PREPARE_RUNTIME_ACL)
      const prepared = await runHost(environment.supervisorPython, ['-I', '-B', script], { signal: context.signal, input: JSON.stringify({ root, capability }) })
      if (prepared.code) throw new Error(`Dependency publication ACL failed: ${prepared.stderr}`)
    }
    const descriptor = { id, language, root, lockHash: hash, packages: path.join(root, 'packages'), environmentId: environment.id, files: await inventory(root) }
    await writeFile(receipt, JSON.stringify(descriptor))
    return { ...descriptor, reused: false }
  }, context.signal)
}
