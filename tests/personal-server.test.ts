import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { randomUUID, createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { PersonalService } from '../src/server/service.ts'
import { personalHttp } from '../src/server/http.ts'
import { ServiceState } from '../src/server/state.ts'
import { ConfigSchema } from '../src/config.ts'
import type { Provider } from '../src/contracts.ts'
import { cloudAgent } from '../src/server/host.ts'
import { proposeDelivery } from '../src/server/deliveries.ts'
import { Registry } from '../src/tools/registry.ts'
import { registerDocker, docker } from '../src/server/docker.ts'
import { draftText } from '../apps/mobile/stream-text.ts'
import { Ledger } from '../src/core/ledger.ts'

const token = 'personal-test-credential-01234567890123456789'
const config = ConfigSchema.parse({ memory: false })
const ask: Provider = { async complete() { return { text: JSON.stringify({ type: 'ask', text: 'Which file?' }), finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5 } } } }
async function fixture(provider = ask) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'runweft-personal-'))
  const service = new PersonalService({ root, config, image: 'runweft-worker:local', provider })
  const server = personalHttp(service, token)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }, base = `http://127.0.0.1:${address.port}/v1`
  const request = async (route: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(`${base}/${route}`, { method, headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, body: await response.json() as any }
  }
  const session = randomUUID(); await service.session(session, 'Test')
  return { root, service, server, base, session, request, async close() { server.close(); server.closeAllConnections(); await service.close() } }
}
async function until(condition: () => boolean, timeout = 7000) {
  const end = Date.now() + timeout
  while (!condition()) { if (Date.now() > end) throw new Error('Condition timed out'); await delay(30) }
}

test('authenticated live output arrives before model completion and reconnects with the current draft', async () => {
  let release!: () => void, started = false
  const barrier = new Promise<void>(resolve => { release = resolve })
  const provider: Provider = { async complete(_messages, _signal, delta) {
    delta('{"type":"ask","text":"正在读取中文'); started = true
    await barrier
    delta('文件"}')
    return { text: '{"type":"ask","text":"正在读取中文文件"}', finishReason: 'stop' }
  } }
  const f = await fixture(provider)
  const controller = new AbortController()
  try {
    assert.equal((await fetch(`${f.base}/sessions/${f.session}/live`)).status, 401)
    const response = await fetch(`${f.base}/sessions/${f.session}/live`, { signal: controller.signal, headers: { Authorization: `Bearer ${token}` } })
    assert.match(response.headers.get('content-type')!, /text\/event-stream/)
    const reader = response.body!.getReader(), decoder = new TextDecoder()
    assert.match(decoder.decode((await reader.read()).value), /"draft":null/)
    await f.request(`sessions/${f.session}/messages`, { id: randomUUID(), prompt: 'Read a file' })
    await until(() => started)
    const chunk = decoder.decode((await reader.read()).value)
    assert.match(chunk, /正在读取中文/)
    assert.equal(f.service.state.requests(f.session)[0]!.status, 'running')
    const reconnect = await fetch(`${f.base}/sessions/${f.session}/live`, { signal: controller.signal, headers: { Authorization: `Bearer ${token}` } })
    const next = reconnect.body!.getReader()
    assert.match(decoder.decode((await next.read()).value), /正在读取中文/)
    release()
    await until(() => f.service.state.requests(f.session)[0]!.status === 'waiting')
    assert.equal(f.service.live.read(f.session), null)
    assert.equal(f.service.state.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type='model.delta'").get()!.n, 0)
    await next.cancel(); await reader.cancel()
  } finally { release(); controller.abort(); await f.close() }
})

test('tool snapshot exposes exact committed arguments and result, redacting credentials', async () => {
  const f = await fixture()
  try {
    const task = f.service.state.store.task(f.session, 'Inspect command')
    const id = f.service.state.store.beginCall(task.id, 'tool', 'exec', { program: 'python3', args: ['-c', 'print(42)'], token })
    f.service.state.store.endCall(id, 'succeeded', { ok: true, output: { exitCode: 0, logs: '42\n' } })
    const response = await f.request(`sessions/${f.session}/snapshot`), calls = response.body.toolCalls
    assert.equal(calls[0].id, id)
    assert.deepEqual(calls[0].args.args, ['-c', 'print(42)'])
    assert.equal(calls[0].result.output.logs, '42\n')
    assert.equal(JSON.stringify(response.body).includes(token), false)
    const ledger = new Ledger(f.service.state.store)
    const interrupted = f.service.state.store.beginCall(task.id, 'tool', 'exec', { program: 'python3', args: [] })
    f.service.state.store.endCall(interrupted, 'unknown', { unknown: true, output: {} })
    ledger.append(task.id, 'resolution', { callId: interrupted, conclusion: 'committed', evidence: [] })
    const recovered = await f.request(`sessions/${f.session}/snapshot`)
    const original = recovered.body.toolCalls.find((call: any) => call.id === interrupted)
    assert.equal(original.resolution.conclusion, 'committed')
    assert.equal(original.status, 'unknown')
  } finally { await f.close() }
})

test('draft display decodes partial JSON text and omits unfinished escapes and hidden fields', () => {
  assert.equal(draftText('{"type":"tool","commentary":"读取\\n中文\\u6587\\u4'), '读取\n中文文')
  assert.equal(draftText('{"type":"answer","text":"结果\\"正确\\""}'), '结果"正确"')
  assert.equal(draftText('{"type":"tool","args":{"program":"secret"}'), '')
  assert.equal(draftText('{"type":"tool","args":{"text":"file body"},"commentary":"写文件'), '写文件')
})

test('personal API requires credentials; stable request ID admits exactly one task', async () => {
  const f = await fixture()
  try {
    assert.equal((await fetch(`${f.base}/sessions`)).status, 401)
    const input = { id: randomUUID(), prompt: 'Read the input file' }
    assert.equal((await f.request(`sessions/${f.session}/messages`, input)).status, 202)
    await until(() => f.service.state.request(input.id)?.status === 'waiting')
    assert.equal((await f.request(`sessions/${f.session}/messages`, input)).status, 202)
    assert.equal(f.service.state.store.messages(f.session).filter(row => row.role === 'user').length, 1)
    assert.equal((await f.request(`sessions/${f.session}/messages`, { ...input, prompt: 'different' })).status, 400)
    assert.equal(f.service.state.db.prepare('SELECT count(*) AS n FROM tasks').get()!.n, 1)
  } finally { await f.close() }
})

test('uploads are payload-bound and paths cannot escape workspace', async () => {
  const f = await fixture()
  try {
    const id = randomUUID(), route = `${f.base}/sessions/${f.session}/uploads/${id}`
    const upload = (data: string, name = 'input.txt') => fetch(route, { method: 'POST', body: data, headers: { Authorization: `Bearer ${token}`, 'x-file-name': encodeURIComponent(name) } })
    assert.equal((await upload('original')).status, 200)
    assert.equal((await upload('original')).status, 200)
    assert.equal((await upload('changed')).status, 400)
    assert.equal((await upload('bad', '../access-token')).status, 400)
    const agent = cloudAgent(f.service.state, config, f.session, 'unused', () => {}, ask)
    assert.equal(agent.options.registry.catalog().some(tool => ['exec_start', 'exec_poll', 'exec_stop'].includes(tool.name)), false)
    await assert.rejects(agent.options.registry.get('read_file').execute({ path: '../../access-token' }, { cwd: f.service.state.store.session(f.session).cwd, signal: new AbortController().signal }), /Permission denied/)
  } finally { await f.close() }
})

test('delivery approval binds an immutable snapshot; later workspace changes do not change download', async () => {
  const f = await fixture()
  try {
    const file = path.join(f.service.state.store.session(f.session).cwd, 'report.txt')
    await writeFile(file, 'approved original')
    const item = await proposeDelivery(f.service.state, f.session, file), route = `sessions/${f.session}/deliveries/${item.deliveryId}`
    assert.equal((await fetch(`${f.base}/${route}`, { headers: { Authorization: `Bearer ${token}` } })).status, 403)
    await writeFile(file, 'later workspace modification')
    assert.equal((await f.request(route, { decision: 'approved' })).status, 200)
    const downloaded = await fetch(`${f.base}/${route}`, { headers: { Authorization: `Bearer ${token}` } })
    assert.equal(await downloaded.text(), 'approved original')
    assert.equal((await f.request(route, { decision: 'denied' })).status, 400)
  } finally { await f.close() }
})

test('service shutdown resumes the original task without submitting another prompt', async () => {
  let called = false
  const waiting: Provider = { async complete(_messages, signal) {
    called = true
    await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    throw new Error('unreachable')
  } }
  const f = await fixture(waiting), id = randomUUID()
  await f.service.start()
  f.service.state.submit(id, f.session, 'Keep this original input'); f.service.tick()
  await until(() => called)
  const original = f.service.state.request(id)!.task
  await f.close()
  const recovered = new PersonalService({ root: f.root, config, image: 'unused', provider: ask })
  try {
    await recovered.start()
    await until(() => recovered.state.request(id)?.status === 'waiting')
    assert.equal(recovered.state.request(id)!.task, original)
    assert.equal(recovered.state.store.messages(f.session).filter(row => row.role === 'user').length, 1)
  } finally { await recovered.close() }
})

test('concurrent conflicting delivery decisions report one actual winner', async () => {
  const f = await fixture()
  try {
    const file = path.join(f.service.state.store.session(f.session).cwd, 'report.txt'); await writeFile(file, 'review this exact file')
    const item = await proposeDelivery(f.service.state, f.session, file), route = `sessions/${f.session}/deliveries/${item.deliveryId}`
    const results = await Promise.all([f.request(route, { decision: 'approved' }), f.request(route, { decision: 'denied' })])
    assert.deepEqual(results.map(row => row.status).sort(), [200, 400])
    const winner = results.find(row => row.status === 200)!.body.status
    assert.equal(f.service.state.db.prepare('SELECT status FROM service_deliveries WHERE id=?').get(item.deliveryId)!.status, winner)
  } finally { await f.close() }
})

test('human stop remains stopped after service restart', async () => {
  let called = false
  const provider: Provider = { async complete(_messages, signal) { called = true; await new Promise((_r, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })); throw new Error('stopped') } }
  const f = await fixture(provider), id = randomUUID()
  f.service.state.submit(id, f.session, 'Stop me'); f.service.tick()
  await until(() => called); f.service.stop(id)
  await until(() => f.service.state.request(id)?.status === 'stopped'); await f.close()
  const service = new PersonalService({ root: f.root, config, image: 'unused', provider: ask })
  try { await service.start(); await delay(80); assert.equal(service.state.request(id)!.status, 'stopped') } finally { await service.close() }
})

test('explicit resume keeps its human clarification on the original task without replaying the old input', async () => {
  const f = await fixture(), original = randomUUID(), resumed = randomUUID()
  try {
    await f.request(`sessions/${f.session}/messages`, { id: original, prompt: 'Create the original report' })
    await until(() => f.service.state.request(original)?.status === 'waiting')
    const task = f.service.state.request(original)!.task!
    f.service.state.store.setStatus(task, 'failed'); f.service.state.set(original, 'failed')
    await f.request(`sessions/${f.session}/messages`, { id: resumed, mode: 'resume', prompt: 'Inspect the original call before continuing; do not run the command again.' })
    await until(() => f.service.state.request(resumed)?.status === 'waiting')
    assert.equal(f.service.state.request(resumed)!.task, task)
    assert.deepEqual(f.service.state.store.messages(f.session).filter(row => row.role === 'user').map(row => row.content),
      ['Create the original report', 'Inspect the original call before continuing; do not run the command again.'])
  } finally { await f.close() }
})

test('a crash between task selection and first input preserves the admitted input and task identity', async () => {
  const f = await fixture(), id = randomUUID()
  f.service.state.submit(id, f.session, 'Original durable input')
  const task = f.service.state.store.task(f.session, 'Original durable input')
  f.service.state.db.prepare("UPDATE service_requests SET status='running',task=? WHERE id=?").run(task.id, id)
  await f.close()
  const recovered = new PersonalService({ root: f.root, config, image: 'unused', provider: ask })
  try {
    await recovered.start(); await until(() => recovered.state.request(id)?.status === 'waiting')
    assert.equal(recovered.state.request(id)!.task, task.id)
    assert.deepEqual(recovered.state.store.messages(f.session).filter(row => row.role === 'user').map(row => row.content), ['Original durable input'])
  } finally { await recovered.close() }
})

test('restart fills the completion-to-delivery snapshot gap without rerunning the task', async () => {
  const f = await fixture(), id = randomUUID(), cwd = f.service.state.store.session(f.session).cwd
  f.service.state.submit(id, f.session, 'Create report')
  const task = f.service.state.store.task(f.session, 'Create report')
  f.service.state.store.setStatus(task.id, 'completed')
  await writeFile(path.join(cwd, 'report.txt'), 'actual result')
  f.service.state.store.event({ type: 'task.completed', sessionId: f.session, taskId: task.id, time: new Date().toISOString(), data: { artifacts: [{ path: path.join(cwd, 'report.txt'), bytes: Buffer.byteLength('actual result'), sha256: createHash('sha256').update('actual result').digest('hex') }] } })
  f.service.state.db.prepare("UPDATE service_requests SET status='running',task=? WHERE id=?").run(task.id, id)
  await f.close()
  const recovered = new PersonalService({ root: f.root, config, image: 'unused', provider: { async complete() { throw new Error('Completed work must not run again') } } })
  try {
    await recovered.start()
    assert.equal(recovered.state.request(id)!.status, 'completed')
    assert.equal(recovered.state.db.prepare('SELECT count(*) AS n FROM service_deliveries').get()!.n, 1)
  } finally { await recovered.close() }
})

test('a changed workspace file cannot replace the verified completion receipt during recovery', async () => {
  const f = await fixture(), id = randomUUID(), cwd = f.service.state.store.session(f.session).cwd
  f.service.state.submit(id, f.session, 'Create report')
  const task = f.service.state.store.task(f.session, 'Create report'); f.service.state.store.setStatus(task.id, 'completed')
  f.service.state.store.event({ type: 'task.completed', sessionId: f.session, taskId: task.id, time: new Date().toISOString(), data: { artifacts: [{ path: path.join(cwd, 'report.txt'), bytes: 8, sha256: createHash('sha256').update('verified').digest('hex') }] } })
  await writeFile(path.join(cwd, 'report.txt'), 'unverified changed file')
  f.service.state.db.prepare("UPDATE service_requests SET status='running',task=? WHERE id=?").run(task.id, id)
  await f.close()
  const recovered = new PersonalService({ root: f.root, config, image: 'unused', provider: ask })
  try {
    await recovered.start()
    assert.equal(recovered.state.db.prepare('SELECT count(*) AS n FROM service_deliveries').get()!.n, 0)
    assert.match(recovered.state.request(id)!.error!, /Verified artifact changed/)
  } finally { await recovered.close() }
})

test('missed schedule occurrences coalesce and cancelled schedules do not dispatch', async () => {
  const f = await fixture()
  try {
    const id = randomUUID(), route = `sessions/${f.session}/schedules`
    const input = { id, prompt: 'Scheduled check', due: Date.now() - 600000, intervalMs: 60000 }
    assert.equal((await f.request(route, input)).status, 200)
    f.service.tick(); f.service.tick()
    await until(() => f.service.state.requests(f.session)[0]?.status === 'waiting')
    assert.equal(f.service.state.requests(f.session).length, 1)
    assert.equal((await f.request(route, { ...input, prompt: 'changed' })).status, 400)
    assert.equal((await f.request(`${route}/${id}`, undefined, 'DELETE')).status, 200)
    f.service.state.db.prepare('UPDATE service_schedules SET due=1 WHERE id=?').run(id)
    f.service.tick(); assert.equal(f.service.state.requests(f.session).length, 1)
  } finally { await f.close() }
})

test('one local service owns the database; close releases ownership', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'runweft-owner-')), state = new ServiceState(root)
  assert.throws(() => new ServiceState(root), /Another Runweft service/)
  state.close()
  new ServiceState(root).close()
})

test('invalid container cwd is rejected before persisting an execution attempt', async () => {
  let turn = 0
  const provider: Provider = { async complete() {
    return { text: JSON.stringify(turn++ === 0 ? { type: 'tool', name: 'exec', args: { program: 'python3', cwd: '../../', args: ['-c', 'print(1)'] } } : { type: 'ask', text: 'Please select a workspace file' }),
      usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' }
  } }
  const f = await fixture(provider)
  try {
    const id = randomUUID(); f.service.state.submit(id, f.session, 'Test path validation'); f.service.tick()
    await until(() => f.service.state.request(id)?.status === 'waiting')
    assert.equal(f.service.state.store.unknown(f.session).length, 0)
    assert.equal(f.service.state.db.prepare("SELECT count(*) AS n FROM calls WHERE name='exec'").get()!.n, 0)
  } finally { await f.close() }
})

test('Docker execution survives lost service ownership and original inspector never repeats the effect', { skip: process.env.RUNWEFT_DOCKER_TEST !== '1' }, async () => {
  const f = await fixture(), registry = new Registry(), controller = new AbortController(), callId = randomUUID()
  const cwd = f.service.state.store.session(f.session).cwd
  registerDocker(registry, f.root, 'runweft-worker:local')
  const context = { cwd, sessionId: f.session, callId, signal: controller.signal, logDirectory: '' }
  const args = { program: 'python3', cwd: '/workspace', args: ['-c', "import time,pathlib; time.sleep(3); pathlib.Path('once.txt').open('a').write('once\\n')"] }
  const run = registry.get('exec').execute(args, context)
  try {
    const startedBy = Date.now() + 15000
    while (true) {
      const running = await docker(['inspect', '--format', '{{.State.Running}}', `rw-${callId}`]).catch(() => 'false')
      if (running === 'true') break
      if (Date.now() > startedBy) throw new Error('Original Docker command never started')
      await delay(100)
    }
    controller.abort(new Error('Service shutting down')); await assert.rejects(run)
    let result = await registry.get('exec').inspect!(args, { ...context, signal: new AbortController().signal })
    const finishedBy = Date.now() + 15000
    while (!result.executionEnded) {
      if (Date.now() > finishedBy) throw new Error('Original Docker command did not finish')
      await delay(200)
      result = await registry.get('exec').inspect!(args, { ...context, signal: new AbortController().signal })
    }
    assert.equal(result.executionEnded, true); assert.equal((result.output as any).exitCode, 0)
    assert.equal(await readFile(path.join(cwd, 'once.txt'), 'utf8'), 'once\n')
    await registry.get('exec').inspect!(args, { ...context, signal: new AbortController().signal })
    assert.equal(await readFile(path.join(cwd, 'once.txt'), 'utf8'), 'once\n')
  } finally { await docker(['rm', '-f', `rw-${callId}`]).catch(() => {}); await f.close() }
})

test('an original created-but-unstarted Docker container is positive non-dispatch evidence', { skip: process.env.RUNWEFT_DOCKER_TEST !== '1' }, async () => {
  const f = await fixture(), registry = new Registry(), callId = randomUUID(), name = `rw-${callId}`
  registerDocker(registry, f.root, 'runweft-worker:local')
  const args = registry.get('exec').validate({ program: 'node', args: ['-e', 'console.log("must not run")'] })
  await mkdir(path.join(f.root, 'executions'), { recursive: true })
  await writeFile(path.join(f.root, 'executions', `${callId}.json`), JSON.stringify({ name, session: f.session, call: callId,
    cwd: f.service.state.store.session(f.session).cwd, signature: createHash('sha256').update(JSON.stringify(args)).digest('hex'), before: {} }))
  try {
    await docker(['create', '--name', name, '--label', `runweft.owner=${createHash('sha256').update(path.resolve(f.root)).digest('hex')}`,
      '--label', `runweft.call=${callId}`, 'runweft-worker:local', 'node', '-e', 'console.log("must not run")'])
    const result = await registry.get('exec').inspect!(args, { cwd: f.service.state.store.session(f.session).cwd, sessionId: f.session, callId, signal: new AbortController().signal, logDirectory: '' })
    assert.equal(result.executionEnded, true); assert.equal((result.output as any).dispatched, false)
    assert.equal(await docker(['inspect', '--format', '{{.State.Status}}', name]), 'created')
  } finally { await docker(['rm', '-f', name]).catch(() => {}); await f.close() }
})


test('mobile presentation binds rounds and exposes authenticated durable notification cursor', async () => {
  const f = await fixture()
  try {
    assert.equal((await fetch(`${f.base}/notifications`)).status, 401)
    const task = f.service.state.store.task(f.session, 'input')
    f.service.state.store.message(f.session, task.id, { role: 'user', content: 'hello' })
    const event = (type: string, data: Record<string, unknown>) => f.service.state.store.event({ sessionId: f.session, taskId: task.id, type, time: new Date().toISOString(), data })
    event('model.started', { purpose: 'history_summary' })
    event('context.compacted', { sourceCount: 12, secretOutput: 'not projected' })
    event('task.completed', { text: 'Done' })
    const snapshot = (await f.request(`sessions/${f.session}/snapshot`)).body
    assert.equal(snapshot.messages.at(-1).taskId, task.id)
    assert.equal(snapshot.tasks.at(-1).id, task.id)
    assert.equal(snapshot.activityEvents.at(-1).data.sourceCount, 12)
    assert.equal(snapshot.activityEvents.at(-1).data.secretOutput, undefined)
    const first = (await f.request('notifications')).body
    assert.equal(first.items.at(-1).session, f.session)
    assert.equal(first.items.at(-1).status, 'completed')
    assert.equal((await f.request(`notifications?after=${first.cursor}`)).body.items.length, 0)
    event('task.interrupted', { text: 'Restarted' })
    const next = (await f.request(`notifications?after=${first.cursor}`)).body
    assert.equal(next.items.length, 1)
    assert.equal(next.items[0].status, 'interrupted')
    assert.ok(next.cursor > first.cursor)
  } finally { await f.close() }
})
