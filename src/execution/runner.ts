import { mkdir, readFile, writeFile, readdir, lstat, copyFile, realpath, unlink, rename } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ToolContext, ToolResult } from '../contracts.ts'
import type { AccessPolicy } from '../permissions.ts'
import { Environments, type Environment } from './environment.ts'
import { WINDOWS_HOST } from './windows-host.ts'
import { hashFile, validateInventory } from './assets.ts'
import { PIP_BOOTSTRAP } from './pip-bootstrap.ts'
import { PROCESS_SUPERVISOR } from './process-supervisor.ts'
import type { Program } from './contract.ts'
import { directoryIdentity, sealResources, preparePriorResources, copyVerifiedTree, type SkillResource } from './resources.ts'
import { probeReadiness } from './readiness.ts'
import { ToolPreconditionError } from '../contracts.ts'

export type { Program } from './contract.ts'
type Snapshot = Record<string, string>
export class ManagedExecution {
  readonly environments: Environments
  readonly policy?: AccessPolicy
  resolveSkills?: (names: string[], context: ToolContext) => Promise<SkillResource[]>
  constructor(home: string, policy?: AccessPolicy) { this.environments = new Environments(home); this.policy = policy }
  async readiness(args: Program, context: ToolContext) {
    return probeReadiness(args, context, (program, probeContext) => this.run(program, { ...probeContext, callId: undefined }, { probe: true }))
  }
  async run(args: Program, context: ToolContext, internal: { probe?: boolean; skills?: SkillResource[] } = {}): Promise<ToolResult> {
    let dispatched = false
    try {
      if (args.requirements && !internal.probe) {
        const readiness = await this.readiness(args, context)
        context.signal.throwIfAborted()
        if (readiness.status !== 'ready') return { ok: false, executionEnded: true, output: { dispatched: false, script_body_not_started: true,
          executionReadiness: readiness, reason: 'Current method requirements are not met; inspect alternatives. This does not establish whole-machine incapability.' } }
      }
      const environment = await this.environments.prepare(context.signal)
      const root = path.join(this.environments.home, 'attempts', randomUUID())
      for (const leaf of ['work', 'inputs', 'control']) await mkdir(path.join(root, leaf), { recursive: true })
      const cwd = path.resolve(context.cwd, args.cwd ?? '.'), snapshot: Snapshot = {}
      this.policy?.assertPath(cwd)
      await this.snapshot(cwd, path.join(root, 'work'), snapshot)
      let prior: Record<string, any>, skills: SkillResource[]
      const skillDirectories: Record<string, string> = {}
      try {
        prior = await preparePriorResources(this.environments.home, root, args.priorCalls ?? [], args.requiredPriorCalls ?? [], context, file => { this.policy?.assertPath(file) })
        skills = internal.skills ?? (args.skills?.length ? await this.resolveSkills?.(args.skills, context) : []) ?? []
        if ((args.skills?.length ?? 0) !== skills.length) throw new Error('Skill resources are not resolved by this host')
        for (const skill of skills) {
          const target = path.join(root, 'inputs/skills', skill.name)
          await copyVerifiedTree(skill.directory, target, skill.files, file => { this.policy?.assertPath(file) }, true)
          skillDirectories[skill.name] = target
        }
      } catch (error) { throw new ToolPreconditionError(String(error)) }
      const translate = (value: string) => {
        if (value.startsWith('@skill/')) {
          const [, name, ...parts] = value.split('/'), directory = skillDirectories[name!]
          if (!directory) throw new ToolPreconditionError('Skill is not supplied to this execution')
          const target = path.resolve(directory, ...parts)
          if (path.relative(directory, target).startsWith('..')) throw new ToolPreconditionError('Skill path escapes bundle')
          return target
        }
        if (!path.isAbsolute(value)) return value
        const relative = path.relative(cwd, value)
        if (!relative.startsWith('..') && !path.isAbsolute(relative)) return path.join(root, 'work', relative)
        return value
      }
      let program: string, argv = args.args.map(translate), packages: string | undefined
      if (args.dependencyEnvironment) {
        if (!/^(?:python|node)-[a-f0-9]{64}$/.test(args.dependencyEnvironment)) throw new Error('Invalid dependency environment ID')
        const descriptor = JSON.parse(await readFile(path.join(this.environments.home, 'dependencies', `${args.dependencyEnvironment}.json`), 'utf8'))
        if (descriptor.environmentId !== environment.id) throw new Error('Dependency environment belongs to a different runtime version; prepare against the current runtime')
        await validateInventory(descriptor.root, descriptor.files); packages = descriptor.packages
      }
      const name = path.basename(args.program).toLowerCase().replace(/\.exe$/, '')
      if (['node', path.basename(process.execPath, '.exe').toLowerCase()].includes(name)) program = environment.node
      else if (['python', 'python3', 'python312'].includes(name)) {
        program = environment.python
        argv = packages ? ['-I', '-B', '-c', 'import sys,runpy;sys.path.insert(0,sys.argv.pop(1));a=sys.argv.pop(1);exec(a) if sys.argv[1:2]==["--runweft-code"] else runpy.run_path(a,run_name="__main__")', packages, ...argv] : ['-I', '-B', ...argv]
        if (packages && args.args[0] === '-c') argv = ['-I', '-B', '-c', 'import sys;sys.path.insert(0,sys.argv.pop(1));exec(sys.argv.pop(1))', packages, args.args[1]!, ...args.args.slice(2).map(translate)]
        if (args.args[0] === '-m' && args.args[1] === 'pip') {
          const directory = path.join(environment.root, 'python', process.platform === 'win32' ? 'Lib/ensurepip/_bundled' : 'lib/python3.12/ensurepip/_bundled')
          const wheel = (await readdir(directory)).find(file => file.startsWith('pip-') && file.endsWith('.whl'))
          if (!wheel) throw new Error('Pinned Python runtime has no pip bootstrap wheel')
          argv = ['-I', '-B', '-c', PIP_BOOTSTRAP, path.join(directory, wheel), ...args.args.slice(2).map(translate)]
        }
      }
      else if (name === 'npm' && environment.npm) { program = environment.node; argv = [environment.npm, ...argv] }
      else if (['ffmpeg', 'ffprobe'].includes(name)) program = path.join(environment.bin, `${name}${process.platform === 'win32' ? '.exe' : ''}`)
      else {
        program = args.program
        // Native binaries can be supplied explicitly; copy into this immutable
        // environment before use instead of granting the host executable tree.
        const source = await this.findExecutable(program)
        const hash = await hashFile(source), target = path.join(root, 'inputs', `${hash.slice(0, 12)}-${path.basename(source)}`)
        await copyFile(source, target); program = target
      }
      const env = { SystemRoot: process.env.SystemRoot ?? '', WINDIR: process.env.WINDIR ?? '',
        HOME: path.join(root, 'work'), USERPROFILE: path.join(root, 'work'), LOCALAPPDATA: path.join(root, 'work'),
        TEMP: path.join(root, 'work'), TMP: path.join(root, 'work'), TMPDIR: path.join(root, 'work'),
        PATH: [environment.bin, path.dirname(environment.node), path.dirname(environment.python), path.join(environment.root, 'python/Scripts')].join(path.delimiter),
        PYTHONNOUSERSITE: '1', PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' }
      Object.assign(env, { npm_config_cache: path.join(root, 'work', '.npm-cache'), NODE_COMPILE_CACHE: path.join(root, 'work', '.node-cache') })
      if (process.platform === 'win32') Object.assign(env, { ComSpec: path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32/cmd.exe') })
      if (packages) Object.assign(env, { NODE_PATH: packages })
      Object.assign(env, { RUNWEFT_PRIOR_RESOURCES: JSON.stringify(prior), RUNWEFT_SKILL_RESOURCES: JSON.stringify(skillDirectories),
        RUNWEFT_COMMAND_INVENTORY: JSON.stringify(['node', 'python', 'python3', 'ffmpeg', 'ffprobe', ...(existsSync(environment.npm ?? '') ? ['npm'] : [])]) })
      if (environment.nodeOptions) Object.assign(env, { NODE_OPTIONS: environment.nodeOptions })
      const request = { root, executable: program, args: argv, environment: env, capability: environment.capability, parentPid: process.pid,
        timeoutMs: args.timeoutMs ?? 600000 }
      const resources = { work: await directoryIdentity(path.join(root, 'work')) }
      await writeFile(path.join(root, 'control/request.json'), JSON.stringify({ ...request, sourceCwd: cwd, snapshot, version: environment.id, resources,
        operation: { callId: context.callId, sessionId: context.sessionId, taskId: context.taskId } }))
      const script = path.join(root, 'control/host.py'); await writeFile(script, WINDOWS_HOST)
      const lease = await this.environments.lease(environment)
      let result: any
      try {
        context.signal.throwIfAborted()
        dispatched = true
        result = process.platform === 'win32' ? await this.windows(environment.supervisorPython, script, request, context.signal)
          : await this.posix(program, argv, path.join(root, 'work'), env, request.timeoutMs, context.signal, root, environment.supervisorPython)
        await writeFile(path.join(root, 'control/execution.json'), JSON.stringify(result))
        if (result.process_tree_exited) await sealResources(root, resources)
        const output = await this.outputs(root)
        if (result.script_body_not_started) return { ok: false, output: { ...result, ...output, dispatched: false, attemptRoot: root }, executionEnded: true }
        if (result.status !== 'completed' || !result.process_tree_exited) return { ok: false, unknown: true, executionEnded: result.process_tree_exited === true,
          output: { ...result, ...output, attemptRoot: root, note: 'Original attempt preserved; no automatic replay' } }
        const { artifacts, deletedPaths } = await this.publish(root, cwd, snapshot)
        await writeFile(path.join(root, 'control/receipt.json'), JSON.stringify({ ...result, artifacts, deletedPaths, environmentId: environment.id }))
        return { ok: result.exitCode === 0, executionEnded: true, artifacts,
          output: { ...result, ...output, artifacts, deletedPaths, attemptRoot: root, environmentId: environment.id, executionResources: resources, priorResources: prior, skillDirectories,
            cwdMapping: { source: cwd, privateWork: path.join(root, 'work') } } }
      } finally { if (result?.process_tree_exited || !dispatched) await lease.release() }
    } catch (error) { if (!dispatched) throw new ToolPreconditionError(String(error)); throw error }
  }
  async inspect(context: ToolContext): Promise<ToolResult> {
    if (!context.callId || !context.sessionId) throw new Error('Original call/session identity missing')
    const directory = path.join(this.environments.home, 'attempts')
    if (!existsSync(directory)) return { ok: false, output: { reason: 'No original attempt receipt; no operation replayed' } }
    for (const id of await readdir(directory)) {
      const root = path.join(directory, id)
      let request
      try { request = JSON.parse(await readFile(path.join(root, 'control/request.json'), 'utf8')) } catch { continue }
      if (request.operation?.callId !== context.callId || request.operation?.sessionId !== context.sessionId) continue
      let execution
      try { execution = JSON.parse(await readFile(path.join(root, 'control/execution.json'), 'utf8')) }
      catch { return { ok: false, output: { attemptRoot: root, reason: 'Original host terminal receipt missing; do not infer non-execution or repeat it' } } }
      const publication = existsSync(path.join(root, 'control/receipt.json')) ? JSON.parse(await readFile(path.join(root, 'control/receipt.json'), 'utf8')) : null
      return { ok: true, executionEnded: execution.process_tree_exited === true,
        output: { execution, publication, ...await this.outputs(root), attemptRoot: root,
          note: 'Actual original Job receipts. Execution end is not proof that all business effects completed or were rolled back.' } }
    }
    return { ok: false, output: { reason: 'No matching original attempt for this session; no operation replayed' } }
  }
  private async snapshot(source: string, destination: string, proof: Snapshot, relative = '', counter = { bytes: 0, files: 0 }) {
    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (['.git', 'node_modules', '.runweft', '.local', '.env'].includes(entry.name) || entry.name.startsWith('.env.')) continue
      const file = path.join(source, entry.name), name = path.join(relative, entry.name), target = path.join(destination, entry.name)
      const info = await lstat(file)
      if (info.isSymbolicLink() || info.nlink > 1 && info.isFile()) throw new Error(`Execution input link rejected: ${file}`)
      this.policy?.assertPath(file)
      if (info.isDirectory()) { await mkdir(target, { recursive: true }); await this.snapshot(file, target, proof, name, counter) }
      else if (info.isFile()) {
        counter.bytes += info.size; counter.files++
        if (counter.bytes > 1024 * 1024 * 1024 || counter.files > 10000) throw new Error('Execution snapshot exceeds 1 GiB/10000 files; choose a bounded working directory')
        const before = await hashFile(file); await copyFile(file, target)
        if (await hashFile(file) !== before || await hashFile(target) !== before) throw new Error('Execution input changed during preparation')
        proof[name] = before
      }
    }
  }
  private async publish(root: string, cwd: string, before: Snapshot) {
    const files: string[] = [], deletedPaths: string[] = []
    const walk = async (directory: string) => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name), info = await lstat(file)
        if (info.isSymbolicLink() || info.isFile() && info.nlink !== 1) throw new Error('Execution output link rejected')
        if (info.isDirectory()) { if (!['node_modules', '__pycache__', '.cache', '.npm-cache', '.node-cache', 'Packages'].includes(entry.name)) await walk(file); continue }
        const relative = path.relative(path.join(root, 'work'), file), hash = await hashFile(file)
        if (before[relative] === hash) continue
        const target = path.join(cwd, relative); this.policy?.assertPath(target, true)
        if (existsSync(target) && (!before[relative] || await hashFile(target) !== before[relative])) throw new Error(`Output publication conflicts with an external change: ${target}`)
        await mkdir(path.dirname(target), { recursive: true })
        const temporary = `${target}.runweft-${randomUUID()}.tmp`; await copyFile(file, temporary); await rename(temporary, target); files.push(target)
      }
    }
    await walk(path.join(root, 'work'))
    for (const [relative, originalHash] of Object.entries(before)) {
      if (existsSync(path.join(root, 'work', relative))) continue
      const target = path.join(cwd, relative); this.policy?.assertPath(target, true)
      if (!existsSync(target)) continue
      if (await hashFile(target) !== originalHash) throw new Error(`Deletion publication conflicts with an external change: ${target}`)
      await unlink(target); deletedPaths.push(target)
    }
    return { artifacts: files, deletedPaths }
  }
  private async outputs(root: string) {
    const head = async (name: string) => { try { return (await readFile(path.join(root, 'control', name), 'utf8')).slice(0, 24000) } catch { return '' } }
    return { stdout: await head('stdout.log'), stderr: await head('stderr.log'), stdoutPath: path.join(root, 'control/stdout.log'), stderrPath: path.join(root, 'control/stderr.log') }
  }
  private async findExecutable(program: string) {
    if (path.isAbsolute(program)) return realpath(program)
    for (const directory of (process.env.PATH ?? '').split(path.delimiter)) for (const extension of process.platform === 'win32' ? ['', '.exe'] : ['']) {
      const file = path.join(directory, program + extension); if (existsSync(file)) return realpath(file)
    }
    throw new Error(`Executable not found: ${program}`)
  }
  private windows(python: string, script: string, spec: unknown, signal: AbortSignal) {
    return new Promise<any>((resolve, reject) => {
      const child = spawn(python, ['-I', '-B', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR } })
      let text = '', error = ''; const stop = () => { child.stdin.write('stop\n') }
      signal.addEventListener('abort', stop, { once: true }); child.stdin.on('error', () => {})
      child.stdin.write(JSON.stringify(spec) + '\n'); if (signal.aborted) stop()
      child.stdout.on('data', chunk => { text += chunk }); child.stderr.on('data', chunk => { error += chunk })
      child.on('error', reject); child.on('close', async code => {
        signal.removeEventListener('abort', stop)
        await writeFile(path.join(path.dirname(script), 'host.stderr.log'), error)
        await writeFile(path.join(path.dirname(script), 'host.stdout.log'), text)
        try {
          const receipt = JSON.parse(text.trim().split(/\r?\n/).at(-1)!)
          if (!receipt.status || code !== 0) throw new Error('Missing trusted terminal receipt')
          resolve(receipt)
        } catch { reject(new Error(`LPAC host missing final receipt: ${error.slice(-1800)}`)) }
      })
    })
  }
  private posix(program: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeout: number, signal: AbortSignal, root: string, supervisor: string) {
    return new Promise<any>((resolve, reject) => {
      const child = spawn(supervisor, ['-I', '-B', '-c', PROCESS_SUPERVISOR], { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
      child.stdin.on('error', () => {})
      child.stdin.end(JSON.stringify({ args: [program, ...args], environment: env, timeoutMs: timeout }))
      let stdout = '', stderr = '', status = 'completed'
      child.stdout.on('data', chunk => { stdout += chunk }); child.stderr.on('data', chunk => { stderr += chunk })
      const stop = () => { status = signal.aborted ? 'cancelled' : 'timed_out'; try { child.kill('SIGTERM') } catch {} }
      const timer = setTimeout(stop, timeout); signal.addEventListener('abort', stop, { once: true })
      child.on('error', reject); child.on('close', async code => {
        clearTimeout(timer); signal.removeEventListener('abort', stop)
        try { process.kill(-child.pid!, 'SIGKILL') } catch {}
        await writeFile(path.join(root, 'control/stdout.log'), stdout); await writeFile(path.join(root, 'control/stderr.log'), stderr)
        resolve({ exitCode: code, status, process_tree_exited: true, lpac: false, isolation: 'current-user-permissions-as-source-macos' })
      })
    })
  }
}
