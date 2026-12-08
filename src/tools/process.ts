import { spawn } from 'node:child_process'
import { mkdir, open } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { defineTool } from './registry.ts'
import { ProgramSchema } from '../execution/contract.ts'

export const ExecSchema = ProgramSchema

export const execTool = defineTool('exec',
  'Execute an actual program with argv (no implicit shell). For shell syntax invoke pwsh or sh explicitly. Runs with the user OS permissions; not a sandbox. stdout/stderr are saved to log files. A timeout/cancel may leave partial side effects.',
  ExecSchema, async (args, context) => {
    context.signal.throwIfAborted()
    await mkdir(context.logDirectory, { recursive: true })
    const id = randomUUID(), stdoutPath = path.join(context.logDirectory, `${id}.stdout.log`), stderrPath = path.join(context.logDirectory, `${id}.stderr.log`)
    const stdout = await open(stdoutPath, 'wx'), stderr = await open(stderrPath, 'wx')
    const env = { ...process.env }
    delete env.RUNWEFT_API_KEY; delete env.OPENAI_API_KEY
    const cwd = path.resolve(context.cwd, args.cwd ?? '.')
    try {
      context.signal.throwIfAborted()
      return await new Promise((resolve, reject) => {
        let cancelled = false, timedOut = false, output = '', errors = '', killTimer: ReturnType<typeof setTimeout> | undefined
        const child = spawn(args.program, args.args, { cwd, env, shell: false, windowsHide: true,
          detached: process.platform !== 'win32', stdio: ['ignore', stdout.fd, stderr.fd] })
        const kill = () => {
          if (!child.pid) return
          if (process.platform === 'win32') {
            const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
            killer.on('error', () => child.kill('SIGKILL'))
          } else {
            try { process.kill(-child.pid, 'SIGTERM') } catch { child.kill('SIGTERM') }
            killTimer = setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL') } catch { /* reaped */ } }, 1500)
            killTimer.unref()
          }
        }
        const abort = () => { cancelled = true; kill() }
        context.signal.addEventListener('abort', abort, { once: true })
        if (context.signal.aborted) abort()
        const timer = setTimeout(() => { timedOut = true; kill() }, args.timeoutMs)
        const clean = () => { clearTimeout(timer); if (killTimer) clearTimeout(killTimer); context.signal.removeEventListener('abort', abort) }
        child.on('error', error => { clean(); resolve({ ok: false, output: { error: error.message, dispatched: false } }) })
        child.on('close', async (code, signal) => {
          clean()
          try {
            const readHead = async (file: typeof stdout) => {
              const buffer = Buffer.alloc(24000), read = await file.read(buffer, 0, buffer.length, 0)
              return buffer.subarray(0, read.bytesRead).toString('utf8')
            }
            // Reopen for reading: execution handles are write-only.
            const out = await open(stdoutPath, 'r'), err = await open(stderrPath, 'r')
            try { output = await readHead(out); errors = await readHead(err) } finally { await out.close(); await err.close() }
            resolve({ ok: code === 0 && !cancelled && !timedOut, unknown: cancelled || timedOut, executionEnded: true,
              output: { exitCode: code, signal, cancelled, timedOut, stdout: output, stderr: errors, stdoutPath, stderrPath,
                note: 'Exit status is process evidence, not semantic verification of the requested result.' } })
          } catch (error) { reject(error) }
        })
      })
    } finally { await stdout.close(); await stderr.close() }
  }, 'write')
