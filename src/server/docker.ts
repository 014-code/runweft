import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, readdir, lstat } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { defineTool, type Registry } from '../tools/registry.ts'
import { hashFile } from '../execution/assets.ts'
import { ExecutionFields } from '../execution/contract.ts'
import { copyVerifiedTree } from '../execution/resources.ts'
import type { SkillExecutor } from '../tools/skills.ts'
import { ToolPreconditionError, type ToolContext, type ToolResult, type Event } from '../contracts.ts'

export async function docker(args: string[]) {
  return new Promise<string>((resolve, reject) => execFile('docker', args,
    { windowsHide: true, timeout: 30000, maxBuffer: 512 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`Docker: ${stderr.trim() || error.message}`))
      else resolve((stdout + stderr).trim())
    }))
}
const Program = z.object({ program: z.string().min(1).max(1024), args: z.array(z.string()).max(128).default([]), ...ExecutionFields,
  cwd: z.string().optional(), timeoutMs: z.number().int().min(1000).max(600000).default(120000) }).strict()
type Receipt = { name: string; session: string; call: string; cwd: string; signature: string; before: Record<string, string> }
async function inventory(root: string, directory = root, output: Record<string, string> = {}) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    if (['node_modules', '.git'].includes(item.name)) continue
    const file = path.join(directory, item.name)
    if (item.isDirectory()) await inventory(root, file, output)
    else if (item.isFile()) {
      if (Object.keys(output).length >= 2000) throw new Error('Workspace exceeds 2000 files')
      output[path.relative(root, file)] = await hashFile(file)
    }
  }
  return output
}
export function registerDocker(registry: Registry, home: string, image: string, emit?: (event: Event) => void) {
  const execution: SkillExecutor = {
    run: async (args, context) => {
      const target = registry.get('exec'), parsed = target.validate(args)
      await target.preflight?.(parsed, context)
      return target.execute(parsed, context)
    },
    inspect: async context => {
      if (!context.callId) throw new Error('Missing original call')
      const receipt = JSON.parse(await readFile(receiptPath(context.callId), 'utf8'))
      return inspect(receipt.args, context)
    },
  }
  const workingDirectory = (cwd: string, value = '.') => {
    if (process.getuid?.() === 0) throw new ToolPreconditionError('Cloud execution requires a non-root service account')
    const mapped = value === '/workspace' ? '.' : value.startsWith('/workspace/') ? value.slice('/workspace/'.length) : value
    const requested = path.resolve(cwd, mapped), relative = path.relative(cwd, requested)
    if (path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) throw new ToolPreconditionError('Command cwd escapes workspace')
    return { requested, relative }
  }
  const owner = createHash('sha256').update(path.resolve(home)).digest('hex')
  const receiptPath = (call: string) => {
    if (!/^[a-f0-9-]{36}$/.test(call)) throw new Error('Invalid original call identity')
    return path.join(home, 'executions', `${call}.json`)
  }
  const inspect = async (originalArgs: unknown, context: ToolContext): Promise<ToolResult> => {
    if (!context.callId) throw new Error('Missing original call')
    let receipt: Receipt
    try { receipt = JSON.parse(await readFile(receiptPath(context.callId), 'utf8')) }
    catch { return { ok: false, unknown: true, output: { reason: 'Original container intent unavailable; no command replayed' } } }
    if (receipt.session !== context.sessionId || receipt.cwd !== context.cwd || receipt.call !== context.callId ||
      ![originalArgs, Program.parse(originalArgs)].some(args => receipt.signature === createHash('sha256').update(JSON.stringify(args)).digest('hex'))) throw new Error('Original execution identity mismatch')
    let state: any
    try { state = JSON.parse(await docker(['inspect', receipt.name]))[0] }
    catch { return { ok: false, unknown: true, output: { container: receipt.name, reason: 'Original container missing; inspect before recovery' } } }
    if (state.Config.Labels?.['runweft.owner'] !== owner || state.Config.Labels?.['runweft.call'] !== context.callId) throw new Error('Container ownership mismatch')
    if (state.State.Status === 'created') return { ok: true, executionEnded: true,
      output: { container: receipt.name, status: 'never_started', dispatched: false, startedAt: state.State.StartedAt,
        note: 'Original owned container exists but its program has never started. Inspection does not start it.' } }
    const logs = await docker(['logs', '--tail', '120', receipt.name])
    if (emit) emit({ type: 'tool.log', sessionId: context.sessionId!, taskId: context.taskId,
      time: new Date().toISOString(), data: { callId: context.callId, text: logs.slice(-24000) } })
    if (state.State.Running) return { ok: true, executionEnded: false,
      output: { container: receipt.name, status: state.State.Status, note: 'Original execution remains active; no replay' } }
    if (state.State.Status !== 'exited') return { ok: false, unknown: true, output: { status: state.State.Status } }
    const after = await inventory(context.cwd), artifacts = Object.keys(after).filter(key => after[key] !== receipt.before[key]).map(key => path.join(context.cwd, key))
    return { ok: true, executionEnded: true, artifacts, output: { container: receipt.name, status: 'exited',
      exitCode: state.State.ExitCode, oomKilled: state.State.OOMKilled, error: state.State.Error,
      logs: logs.slice(-24000), artifacts, workspace: context.cwd, containerWorkspace: '/workspace' } }
  }
  const tool = defineTool('exec', 'Execute Node, Python, FFmpeg or a Linux program in an isolated persistent Docker container. Use relative paths under /workspace. No network, secrets or host mounts outside the workspace. Preinstalled: python3 + Pillow, node, ffmpeg, ffprobe. Final output includes actual exitCode/logs/changed files. Inspect an interrupted original call with operation_inspect; never repeat unknown commands.', Program,
    async (args, context) => {
      if (!context.sessionId || !context.callId) throw new Error('Execution identity missing')
      const base = await lstat(context.cwd)
      if (!base.isDirectory() || base.isSymbolicLink()) throw new Error('Invalid workspace')
      const { relative: rel } = workingDirectory(context.cwd, args.cwd)
      const signature = createHash('sha256').update(JSON.stringify(args)).digest('hex')
      const mounts: string[] = [], resources: Record<string, string> = {}
      for (const resource of args.skills.length ? await execution.resolveSkills?.(args.skills, context) ?? [] : []) {
        const target = path.join(home, 'executions', `${context.callId}-skills`, resource.name)
        await copyVerifiedTree(resource.directory, target, resource.files, undefined, true)
        mounts.push('--mount', `type=bind,source=${target},target=/runweft-skills/${resource.name},readonly`)
        resources[resource.name] = `/runweft-skills/${resource.name}`
      }
      if (args.skills.some(name => !resources[name])) throw new ToolPreconditionError('Skill resource unavailable; no command dispatched')
      const receipt: Receipt = { name: `rw-${context.callId}`, session: context.sessionId, call: context.callId,
        cwd: context.cwd, signature, before: await inventory(context.cwd) }
      await mkdir(path.join(home, 'executions'), { recursive: true, mode: 0o700 })
      if (context.signal.aborted) throw new ToolPreconditionError('Stopped before Docker admission; no program dispatched')
      // Persist original identity before Docker dispatch. Existing identity is never recreated.
      await writeFile(receiptPath(context.callId), JSON.stringify({ ...receipt, args }), { flag: 'wx', mode: 0o600 })
      const translate = (text: string) => {
        if (text.startsWith('@skill/')) {
          const match = /^@skill\/([^/]+)\/(.+)$/.exec(text)
          if (!match || !resources[match[1]!] || match[2]!.split('/').some(part => ['.', '..', ''].includes(part))) throw new ToolPreconditionError('Invalid Skill script reference')
          return `${resources[match[1]!]}/${match[2]}`
        }
        return text.split(context.cwd).join('/workspace')
      }
      await docker(['create', '--name', receipt.name, '--label', `runweft.owner=${owner}`, '--label', `runweft.call=${context.callId}`,
        '--init', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--network=none',
        '--pids-limit=128', '--memory=1g', '--cpus=1', '--log-opt=max-size=10m', '--log-opt=max-file=1',
        '--tmpfs', '/tmp:rw,nosuid,size=256m', '--env', 'HOME=/tmp', '--env', 'XDG_CACHE_HOME=/tmp/.cache',
        '--user', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
        '--env', `RUNWEFT_SKILL_RESOURCES=${JSON.stringify(resources)}`, ...mounts,
        '--mount', `type=bind,source=${context.cwd},target=/workspace`, '--workdir', `/workspace/${rel.split(path.sep).join('/')}`,
        image, 'timeout', '--signal=TERM', '--kill-after=5s', `${Math.ceil(args.timeoutMs / 1000)}s`, args.program === 'python' ? 'python3' : args.program, ...args.args.map(translate)])
      if (context.signal.aborted) return { ok: false, executionEnded: true, output: { container: receipt.name, status: 'never_started', dispatched: false } }
      await docker(['start', receipt.name])
      try {
        while (true) {
          context.signal.throwIfAborted()
          const state = await inspect(args, context)
          if (state.executionEnded) return { ...state, ok: (state.output as any).exitCode === 0 }
          await delay(700, undefined, { signal: context.signal })
        }
      } catch (error) {
        if (context.signal.aborted && context.signal.reason?.message !== 'Service shutting down') await docker(['stop', '--time', '3', receipt.name]).catch(() => {})
        throw error
      }
    }, 'write')
  tool.inspect = inspect
  tool.preflight = async (raw, context) => {
    const args = Program.parse(raw), { requested } = workingDirectory(context.cwd, args.cwd)
    if (args.dependencyEnvironment || args.priorCalls.length || args.requiredPriorCalls.length) throw new ToolPreconditionError('Cloud Docker does not support desktop dependency environments or prior-resource staging')
    if (args.requirements?.network) throw new ToolPreconditionError('Docker worker has no network')
    if (args.requirements?.pythonModules?.length || args.requirements?.commands?.length) {
      const checks = JSON.stringify({ modules: args.requirements.pythonModules ?? [], commands: args.requirements.commands ?? [] })
      const script = 'import json,importlib.util,shutil,sys;c=json.loads(sys.argv[1]);missing=[m for m in c["modules"] if importlib.util.find_spec(m) is None]+[n for n in c["commands"] if shutil.which(n) is None];print(json.dumps(missing));sys.exit(bool(missing))'
      try { await docker(['run', '--rm', '--network=none', '--read-only', '--cap-drop=ALL', image, 'python3', '-c', script, checks]) }
      catch (error) { throw new ToolPreconditionError(`Worker requirements not met: ${String(error)}`) }
    }
    if (args.skills.length) {
      if (!execution.resolveSkills) throw new ToolPreconditionError('Skill execution unavailable')
      await execution.resolveSkills(args.skills, context)
    }
    if (!(await lstat(requested)).isDirectory()) throw new ToolPreconditionError('Command cwd is not a directory')
  }
  registry.add(tool)
  return execution
}
