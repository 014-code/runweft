import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { ConfigSchema } from '../src/config.ts'
import type { Provider } from '../src/contracts.ts'
import { PersonalService } from '../src/server/service.ts'
import { personalHttp } from '../src/server/http.ts'
import { docker } from '../src/server/docker.ts'

// Deterministic model decisions isolate queue/cancellation semantics. Commands,
// Docker containers, HTTP transport, SQLite and the wall-clock scheduler are real.
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'runweft-lifecycle-'))
  const config = ConfigSchema.parse({ memory: false }), attempts = new Map<string, number>()
  let service: PersonalService, http: ReturnType<typeof personalHttp>, base = ''
  const token = 'local-lifecycle-credential-with-at-least-32-characters'
  const provider: Provider = { async complete() {
    const row = service.state.db.prepare("SELECT * FROM service_requests WHERE status='running' LIMIT 1").get()!
    const task = String(row.task), count = attempts.get(task) ?? 0; attempts.set(task, count + 1)
    const seconds = String(row.prompt).includes('long-running') ? 120 : 0.2
    const action = count === 0 ? { type: 'tool', name: 'exec', args: { program: 'python3', args: ['-c',
      `from pathlib import Path; import time; print('worker-started',flush=True); time.sleep(${seconds}); Path('result.txt').write_text('actual worker result'); print('worker-finished',flush=True)`], timeoutMs: 180000 } }
      : { type: 'ask', text: 'The command has finished; waiting for the next instruction.' }
    return { text: JSON.stringify(action), finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
  } }
  const start = async () => {
    service = new PersonalService({ root, config, image: 'runweft-worker:local', provider })
    http = personalHttp(service, token)
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(http.address() as { port: number }).port}/v1`
    await service.start()
  }
  const close = async () => { http.close(); http.closeAllConnections(); await service.close() }
  await start()
  const api = async (route: string, data?: unknown, method = data ? 'POST' : 'GET') => {
    const response = await fetch(`${base}/${route}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined })
    assert.equal(response.ok, true, `HTTP ${response.status} at ${route}`)
    return response.json() as Promise<any>
  }
  const session = async () => { const id = randomUUID(); await api('sessions', { id, title: 'Lifecycle fixture' }); return id }
  return { root, api, session, start, close, get service() { return service }, attempts }
}
async function until(check: () => unknown | Promise<unknown>, timeout = 90000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { if (await check()) return; await delay(100) }
  throw new Error('Lifecycle assertion timed out')
}
const enabled = process.env.RUNWEFT_DOCKER_TEST === '1'

test('HTTP queue cancellation and active Docker stop survive restart without dispatching stopped work', { skip: !enabled }, async () => {
  const f = await fixture(), containers: string[] = []
  try {
    const first = await f.session(), second = await f.session(), third = await f.session()
    const active = randomUUID(), cancelled = randomUUID(), queued = randomUUID()
    await f.api(`sessions/${first}/messages`, { id: active, prompt: 'long-running command' })
    let call = ''
    await until(async () => {
      const snapshot = await f.api(`sessions/${first}/snapshot`)
      call = snapshot.toolCalls.find((row: any) => row.name === 'exec')?.id ?? ''
      if (!call) return false
      try { return (await docker(['logs', `rw-${call}`])).includes('worker-started') } catch { return false }
    })
    containers.push(`rw-${call}`)
    const input = { id: queued, prompt: 'short command after stopped work' }
    await f.api(`sessions/${second}/messages`, { id: cancelled, prompt: 'must never dispatch' })
    await f.api(`sessions/${third}/messages`, input)
    await f.api(`sessions/${third}/messages`, input)
    assert.equal(f.service.state.request(queued)!.status, 'queued')
    await f.api(`requests/${cancelled}/stop`, {})
    await f.api(`requests/${active}/stop`, {})
    await until(() => f.service.state.request(active)?.status === 'stopped')
    await until(() => f.service.state.request(queued)?.status === 'waiting')
    assert.equal(f.service.state.request(cancelled)!.task, null)
    assert.equal(f.service.state.db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE session_id=?').get(third)!.n, 1)
    assert.equal(await readFile(path.join(f.service.state.store.session(third).cwd, 'result.txt'), 'utf8'), 'actual worker result')
    const actual = JSON.parse(await docker(['inspect', `rw-${call}`]))[0]
    assert.equal(actual.State.Running, false)
    const completed = await f.api(`sessions/${third}/snapshot`)
    containers.push(...completed.toolCalls.filter((row: any) => row.name === 'exec').map((row: any) => `rw-${row.id}`))
    const originalAttempts = [...f.attempts.entries()]
    await f.close(); await f.start(); await delay(1200)
    assert.equal(f.service.state.request(active)!.status, 'stopped')
    assert.equal(f.service.state.request(cancelled)!.status, 'stopped')
    assert.deepEqual([...f.attempts.entries()], originalAttempts)
  } finally {
    await f.close()
    for (const name of containers) await docker(['rm', '-f', name]).catch(() => {})
  }
})

test('real timer dispatches once and fixed-interval Docker work; cancellation persists across restart', { skip: !enabled }, async () => {
  const f = await fixture(), containers: string[] = []
  try {
    const onceSession = await f.session(), intervalSession = await f.session()
    const once = randomUUID(), interval = randomUUID(), due = Date.now() + 500
    await f.api(`sessions/${onceSession}/schedules`, { id: once, prompt: 'one-time command', due, intervalMs: null })
    await f.api(`sessions/${intervalSession}/schedules`, { id: interval, prompt: 'periodic command', due, intervalMs: 60000 })
    await until(() => f.service.state.requests(onceSession)[0]?.status === 'waiting')
    await until(() => f.service.state.requests(intervalSession)[0]?.status === 'waiting')
    await until(() => f.service.state.requests(intervalSession).length >= 2, 100000)
    await until(() => f.service.state.requests(intervalSession).every(row => row.status === 'waiting'))
    await f.api(`sessions/${intervalSession}/schedules/${interval}`, undefined, 'DELETE')
    assert.equal(f.service.state.requests(onceSession).length, 1)
    const snapshots = await Promise.all([f.api(`sessions/${onceSession}/snapshot`), f.api(`sessions/${intervalSession}/snapshot`)])
    for (const snapshot of snapshots) containers.push(...snapshot.toolCalls.filter((row: any) => row.name === 'exec').map((row: any) => `rw-${row.id}`))
    assert.equal(containers.length, 3)
    await f.close(); await f.start()
    // A disabled occurrence stays disabled even when its next due time is past.
    f.service.state.db.prepare('UPDATE service_schedules SET due=1 WHERE id=?').run(interval)
    f.service.tick(); await delay(1200)
    assert.equal(f.service.state.requests(intervalSession).length, 2)
    assert.equal(f.service.state.requests(onceSession).length, 1)
  } finally {
    await f.close()
    for (const name of containers) await docker(['rm', '-f', name]).catch(() => {})
  }
})
