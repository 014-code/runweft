// A supervisor for one original process. Status files are receipts from this
// trusted host, not stdout assertions from the program being executed.
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, renameSync, openSync, closeSync, existsSync } from 'node:fs'
import path from 'node:path'
import { ManagedExecution } from '../execution/runner.ts'
import { AccessPolicy } from '../permissions.ts'
import type { Program } from '../execution/contract.ts'
import type { SkillResource } from '../execution/resources.ts'
import { ToolPreconditionError } from '../contracts.ts'

const root = process.argv[2]!
const spec = JSON.parse(readFileSync(path.join(root, 'request.json'), 'utf8')) as Program & { cwd: string; ownerPid: number; managedHome?: string;
  operation?: { sessionId?: string; taskId?: string; callId?: string }; skillResources?: SkillResource[] }
const stdout = openSync(path.join(root, 'stdout.log'), 'a'), stderr = openSync(path.join(root, 'stderr.log'), 'a')
let stopped = false, ended = false
const persist = (value: unknown) => {
  const temporary = path.join(root, `status.${process.pid}.tmp`)
  writeFileSync(temporary, JSON.stringify(value)); renameSync(temporary, path.join(root, 'status.json'))
}
if (spec.managedHome) {
  const abort = new AbortController()
  const watchManaged = setInterval(() => {
    if (existsSync(path.join(root, 'stop'))) abort.abort()
    try { process.kill(spec.ownerPid, 0) } catch { abort.abort() }
  }, 100)
  process.on('SIGTERM', () => abort.abort()); process.on('SIGINT', () => abort.abort())
  persist({ status: 'starting', supervisorPid: process.pid, startedAt: new Date().toISOString() })
  try {
    const executor = new ManagedExecution(spec.managedHome, new AccessPolicy(spec.managedHome, spec.cwd))
    const result = await executor.run(spec, { cwd: spec.cwd, logDirectory: root, signal: abort.signal, ...spec.operation }, { skills: spec.skillResources })
    const output = result.output as Record<string, unknown>
    writeFileSync(path.join(root, 'stdout.log'), String(output.stdout ?? ''))
    writeFileSync(path.join(root, 'stderr.log'), String(output.stderr ?? ''))
    persist({ ...output, status: abort.signal.aborted ? 'cancelled' : result.ok ? 'succeeded' : result.unknown ? 'unknown' : 'failed', executionEnded: result.executionEnded,
      artifacts: result.artifacts, finishedAt: new Date().toISOString() })
  } catch (error) { persist({ status: error instanceof ToolPreconditionError ? 'failed' : 'unknown', error: String(error),
    dispatched: error instanceof ToolPreconditionError ? false : undefined, executionEnded: error instanceof ToolPreconditionError }) }
  finally { clearInterval(watchManaged); closeSync(stdout); closeSync(stderr) }
} else {
const child = spawn(spec.program, spec.args, { cwd: spec.cwd, env: process.env, shell: false, windowsHide: true,
  detached: process.platform !== 'win32', stdio: ['ignore', stdout, stderr] })
const stop = () => {
  if (stopped || ended) return
  stopped = true
  if (!child.pid) return
  if (process.platform === 'win32') {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    killer.on('error', () => child.kill('SIGKILL'))
  } else {
    try { process.kill(-child.pid, 'SIGTERM') } catch { child.kill('SIGTERM') }
    setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL') } catch { /* reaped */ } }, 1000).unref()
  }
}
child.on('spawn', () => persist({ status: 'running', pid: child.pid, supervisorPid: process.pid, startedAt: new Date().toISOString() }))
child.on('error', error => { ended = true; persist({ status: 'failed', dispatched: false, error: error.message }); clearInterval(watch); closeSync(stdout); closeSync(stderr) })
child.on('close', (code, signal) => {
  if (ended) return
  ended = true; clearInterval(watch); closeSync(stdout); closeSync(stderr)
  persist({ status: stopped ? 'cancelled' : code === 0 ? 'succeeded' : 'failed', exitCode: code, signal, executionEnded: true, finishedAt: new Date().toISOString() })
})
const watch = setInterval(() => {
  if (existsSync(path.join(root, 'stop'))) { stop(); return }
  try { process.kill(spec.ownerPid, 0) } catch { stop() }
}, 200)
process.on('SIGTERM', stop); process.on('SIGINT', stop)
}
