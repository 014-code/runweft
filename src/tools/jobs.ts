import { spawn } from 'node:child_process'
import { mkdir, writeFile, readFile, open } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { Store } from '../storage.ts'
import { Ledger } from '../core/ledger.ts'
import { defineTool, type Registry } from './registry.ts'
import { ProgramSchema } from '../execution/contract.ts'
import { skillScope } from './skills.ts'
import { ToolPreconditionError } from '../contracts.ts'

export function registerJobs(registry: Registry, store: Store, ledger: Ledger) {
  const startSchema = ProgramSchema.omit({ timeoutMs: true })
  const job = (id: string, session?: string) => {
    if (!session) throw new Error('Session context missing')
    const row = ledger.sessionRecords(session, 'job').find(row => row.id === id)
    if (!row) throw new Error('Original job does not belong to this session')
    return { ...JSON.parse(row.body), task: row.task_id } as { root: string; task: string; originalCallId?: string }
  }
  const inspect = async (root: string): Promise<Record<string, unknown>> => {
    let status: Record<string, unknown>
    try { status = JSON.parse(await readFile(path.join(root, 'status.json'), 'utf8')) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'starting' }; throw error }
    const head = async (name: string) => {
      const file = await open(path.join(root, name), 'r')
      try { const buffer = Buffer.alloc(16000), n = await file.read(buffer, 0, buffer.length, 0); return buffer.subarray(0, n.bytesRead).toString('utf8') }
      finally { await file.close() }
    }
    return { ...status, stdout: await head('stdout.log'), stderr: await head('stderr.log'), stdoutPath: path.join(root, 'stdout.log'), stderrPath: path.join(root, 'stderr.log') }
  }
  if (!registry.tools.has('exec_start')) registry.add(defineTool('exec_start', 'Start one supervised long-running program. Returns the original jobId; use exec_poll/exec_stop instead of launching it again. A started/running receipt is not completed work.',
    startSchema, async (args, context) => {
      if (!context.taskId || !context.sessionId) throw new Error('Task context missing')
      context.signal.throwIfAborted()
      for (const row of ledger.records(context.taskId, 'job')) {
        const existing = JSON.parse(row.body)
        if (JSON.stringify(startSchema.parse(existing.args)) === JSON.stringify(args) && ['running', 'starting'].includes(String((await inspect(existing.root)).status)))
          return { ok: false, output: { dispatched: false, originalJobId: row.id, reason: 'The same original command is already active. Poll that job instead of launching it again.' } }
      }
      const root = path.join(store.root, 'jobs', randomUUID())
      await mkdir(root, { recursive: true })
      const skillResources = await Promise.all((args.skills ?? []).map(name => {
        if (!registry.skillCatalog) throw new Error('Skill catalog unavailable')
        return registry.skillCatalog.resource(name, true, skillScope(context))
      }))
      await writeFile(path.join(root, 'request.json'), store.encode({ ...args, cwd: path.resolve(context.cwd, args.cwd ?? '.'), ownerPid: process.pid, managedHome: registry.managedHome,
        operation: { sessionId: context.sessionId, taskId: context.taskId, callId: context.callId }, skillResources }))
      const workerJs = fileURLToPath(new URL('./job-worker.js', import.meta.url)), worker = existsSync(workerJs) ? workerJs : fileURLToPath(new URL('./job-worker.ts', import.meta.url))
      const env = { ...process.env }; delete env.RUNWEFT_API_KEY; delete env.OPENAI_API_KEY
      const id = ledger.append(context.taskId, 'job', { root, args, originalCallId: context.callId })
      const child = spawn(process.execPath, [worker, root], { detached: true, windowsHide: true, stdio: 'ignore', env })
      await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) }); child.unref()
      ledger.append(context.taskId, 'job_started', { jobId: id, supervisorPid: child.pid })
      const started = Date.now()
      while (!existsSync(path.join(root, 'status.json')) && Date.now() - started < 5000) await delay(50, undefined, { signal: context.signal })
      return { ok: true, output: { jobId: id, ...await inspect(root) } }
    }, 'write'))
  if (!registry.tools.has('exec_poll')) registry.add(defineTool('exec_poll', 'Read the SAME original job. waitMs waits without relaunching. Job output/status are real supervisor receipts. Read full log files when previews are insufficient.',
    z.object({ jobId: z.string(), waitMs: z.number().int().min(0).max(30000).default(30000) }).strict(), async (args, context) => {
      const { root, originalCallId } = job(args.jobId, context.sessionId), until = Date.now() + args.waitMs
      let result = await inspect(root)
      while (['running', 'starting'].includes(String(result.status)) && Date.now() < until) {
        await delay(100, undefined, { signal: context.signal }); result = await inspect(root)
      }
      return { ok: !['failed', 'cancelled', 'unknown'].includes(String(result.status)), unknown: ['cancelled', 'unknown'].includes(String(result.status)),
        unresolvedCallId: ['cancelled', 'unknown'].includes(String(result.status)) ? originalCallId : undefined,
        executionEnded: result.executionEnded === true, artifacts: Array.isArray(result.artifacts) ? result.artifacts as string[] : undefined, output: { jobId: args.jobId, ...result } }
    }))
  if (!registry.tools.has('exec_stop')) registry.add(defineTool('exec_stop', 'Request termination of the original supervised job tree. This does not undo already committed file/network effects. Poll its original jobId for actual exit.',
    z.object({ jobId: z.string() }).strict(), async (args, context) => {
      const { root } = job(args.jobId, context.sessionId)
      await writeFile(path.join(root, 'stop'), '')
      return { ok: true, output: { jobId: args.jobId, stopRequested: true, ...await inspect(root) } }
    }, 'write'))
  registry.get('exec_start').inspect = async (_args, context) => {
    if (!context.sessionId || !context.callId) throw new Error('Original call context missing')
    const row = ledger.sessionRecords(context.sessionId, 'job').find(row => JSON.parse(row.body).originalCallId === context.callId)
    if (!row) return { ok: false, output: { reason: 'Original dispatch has no job receipt; no replay attempted' } }
    const result = await inspect(JSON.parse(row.body).root)
    return { ok: !['starting', 'running'].includes(String(result.status)), executionEnded: result.executionEnded === true, output: { jobId: row.id, ...result } }
  }
  registry.tools.get('exec_start')!.preflight = async (raw, context) => {
    try { for (const name of (raw as { skills?: string[] }).skills ?? []) {
      if (!registry.skillCatalog) throw new Error('Skill catalog unavailable')
      await registry.skillCatalog.resource(name, true, skillScope(context))
    } } catch (error) { throw new ToolPreconditionError(String(error)) }
  }
  return { async refreshSession(session: string) {
    for (const row of ledger.sessionRecords(session, 'job')) {
      const saved = JSON.parse(row.body), result = await inspect(saved.root)
      if (result.status !== 'cancelled' || !saved.originalCallId || !store.db.prepare('SELECT id FROM calls WHERE id=?').get(saved.originalCallId)) continue
      if (ledger.sessionRecords(session, 'unresolved_effect').some(entry => JSON.parse(entry.body).callId === saved.originalCallId)) continue
      ledger.append(row.task_id, 'unresolved_effect', { callId: saved.originalCallId, jobId: row.id, status: result.status, executionEnded: result.executionEnded })
    }
  }, async assertFinished(taskId: string) {
    for (const row of ledger.records(taskId, 'job')) {
      const result = await inspect(JSON.parse(row.body).root)
      if (['starting', 'running'].includes(String(result.status))) throw new Error(`Original job ${row.id} is still active. Poll it, do not declare completion or launch it again.`)
    }
  }, async stopOwned(taskId?: string) {
    if (!taskId) return
    for (const row of ledger.records(taskId, 'job')) {
      const { root } = JSON.parse(row.body)
      const status = await inspect(root)
      if (['starting', 'running'].includes(String(status.status))) await writeFile(path.join(root, 'stop'), '')
    }
  } }
}
