import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/storage.ts'
import { Agent } from '../src/core/agent.ts'
import { Registry } from '../src/tools/registry.ts'
import { registerFileTools } from '../src/tools/files.ts'
import { AccessPolicy } from '../src/permissions.ts'
import { historyContext } from '../src/core/history.ts'
import { deleteSession } from '../src/sessions.ts'
import { ResponsesProvider } from '../src/providers/responses.ts'
import { ConfigSchema } from '../src/config.ts'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { listenHttp } from './http-fixture.ts'
import { mcpMedia } from '../src/tools/mcp-media.ts'
import { quoteLocations } from '../src/core/evidence.ts'
import { declinesMemory, requestsMemoryWrite } from '../src/memory.ts'
import { createHost } from '../src/host.ts'
import type { Provider } from '../src/contracts.ts'

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'runweft-runtime03-')), cwd = path.join(root, 'work'); await mkdir(cwd)
  const store = new Store(path.join(root, 'state')), registry = new Registry(), policy = new AccessPolicy(store.root, cwd)
  registry.policy = policy; registerFileTools(registry)
  const session = store.createSession(cwd)
  return { root, cwd, store, registry, policy, session, close: async () => { store.close(); await rm(root, { recursive: true, force: true }) } }
}

test('evidence repair locates exact primitive number/boolean pointers without a wrapper prefix', () => {
  assert.deepEqual(quoteLocations('{"ok":true,"output":{"written":1}}', '1'), ['/output/written'])
  assert.deepEqual(quoteLocations('{"ok":true,"output":{"written":1}}', 'true'), ['/ok'])
})

test('negative remember requests are not converted into permission to persist', () => {
  for (const text of ['不要记住这件事', '别记下这些信息', 'Do not remember this', "Don't remember my preference", '本次不要使用长期记忆']) {
    assert.equal(declinesMemory(text), true); assert.equal(requestsMemoryWrite(text), false)
  }
  assert.equal(requestsMemoryWrite('请记住我偏好中文'), true)
  assert.equal(requestsMemoryWrite('请忘记刚才那条记忆'), true)
})

test('revocation during model I/O rejects the old candidate before any write intent', async () => {
  const f = await fixture()
  try {
    let calls = 0
    const provider: Provider = { async complete() {
      const action = calls++ === 0 ? { type: 'tool', name: 'write_file', args: { path: 'stale.txt', text: 'stale', overwrite: false } } : { type: 'ask', text: 'Write authority was revoked' }
      if (calls === 1) f.policy.save({ mode: 'restricted', readRoots: [f.cwd], writeRoots: [] })
      return { text: JSON.stringify(action), usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' }
    } }
    await new Agent({ ...f, provider }).run(f.session, 'Write a file', new AbortController().signal)
    assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM calls WHERE kind='tool'").get()!.n, 0)
    assert.equal(f.store.latestTask(f.session)!.status, 'waiting')
  } finally { await f.close() }
})

test('revoked cached file bodies and their summaries cannot leak through history_read or decision input', async () => {
  const f = await fixture()
  try {
    const provider: Provider = { async complete() { throw new Error('Must not summarize withheld data') } }
    const agent = new Agent({ ...f, provider }), task = f.store.task(f.session, 'Inspect old source')
    agent.ledger.initialize(task.id, task.prompt)
    const outside = path.join(f.root, 'outside.txt'); await writeFile(outside, 'withheld-secret')
    f.store.message(f.session, task.id, { role: 'system', content: JSON.stringify({ type: 'observation', name: 'read_file', ok: true, output: { path: outside, text: 'withheld-secret' } }) })
    agent.ledger.append(task.id, 'summary', { messageIds: [1], summary: { completed: ['withheld-secret'] } })
    f.policy.save({ mode: 'restricted', readRoots: [f.cwd] })
    const messages = await historyContext({ ...f, ledger: agent.ledger, provider, task: task.id, signal: new AbortController().signal, maxBytes: 30000,
      system: { role: 'system', content: 'Trusted' }, runtime: {}, canRead: text => f.policy.canReadRecord(text), emit: () => {} })
    assert.ok(!JSON.stringify(messages).includes('withheld-secret'))
    assert.ok(JSON.stringify(messages).includes('permission_withheld_history'))
    await assert.rejects(f.registry.get('history_read').execute({ ref: 'message:1', offset: 0, limit: 100 }, { cwd: f.cwd, logDirectory: f.root, signal: new AbortController().signal, sessionId: f.session, taskId: task.id }), /permission no longer/)
  } finally { await f.close() }
})

test('opt-out blocks memory tools at dispatch and prevents background candidates', async () => {
  const f = await fixture()
  try {
    let calls = 0
    const provider: Provider = { async complete() {
      const action = calls++ === 0 ? { type: 'tool', name: 'memory_recall', args: { query: 'preference' } } : { type: 'ask', text: 'Memory disabled' }
      return { text: JSON.stringify(action), usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' }
    } }
    const agent = new Agent({ ...f, provider })
    await agent.run(f.session, '本次不要使用长期记忆', new AbortController().signal, false, { noMemory: true })
    assert.equal(f.store.latestTask(f.session)!.status, 'waiting')
    assert.equal(agent.memory.list().length, 0)
    assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM memory_jobs').get()!.n, 0)
    assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM calls WHERE kind='tool'").get()!.n, 0)
  } finally { await f.close() }
})

test('a dead process running write cannot be deleted as a settled conversation', async () => {
  const f = await fixture()
  try {
    const task = f.store.task(f.session, 'Write original')
    f.store.beginCall(task.id, 'tool', 'remote_write', { target: 'original' })
    assert.throws(() => deleteSession(f.store, f.session), /unresolved/)
    assert.equal(f.store.unknown(f.session).length, 1)
  } finally { await f.close() }
})

test('a paraphrased memory proposal is corrected before dispatch without creating unknown effects', async () => {
  const f = await fixture()
  try {
    let calls = 0
    const provider: Provider = { async complete() {
      const action = calls++ === 0 ? { type: 'tool', name: 'memory_observe', args: {
        operation: 'add', source: { ref: 'message:1', quote: '请记住' }, text: 'I prefer Chinese reports' } }
        : calls === 2 ? { type: 'tool', name: 'memory_observe', args: {
          operation: 'add', source: { ref: 'message:1', quote: '请记住' }, text: '我偏好中文报告' } }
          : { type: 'ask', text: 'Saved with actual receipt' }
      return { text: JSON.stringify(action), usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' }
    } }
    const agent = new Agent({ ...f, provider })
    await agent.run(f.session, '请记住：我偏好中文报告', new AbortController().signal)
    assert.equal(f.store.unknown(f.session).length, 0)
    assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM calls WHERE kind='tool'").get()!.n, 1)
    assert.equal(agent.memory.list()[0]!.text, '我偏好中文报告')
  } finally { await f.close() }
})

test('post-delivery memory filtering releases the conversation writer and can be flushed separately', async () => {
  const f = await fixture()
  let release!: () => void, started!: () => void
  const observing = new Promise<void>(resolve => { started = resolve }), pending = new Promise<void>(resolve => { release = resolve })
  const provider: Provider = { async complete(messages) {
    let text: string
    if (messages[0]!.content.includes('PURPOSE: memory_observation')) { started(); await pending; text = '{"accepted":[0]}' }
    else if (messages[0]!.content.includes('PURPOSE: answer_admission')) text = '{"answerOnly":true,"explanation":"Acknowledge a preference"}'
    else text = '{"type":"answer","text":"收到","memoryCandidates":[{"ref":"message:1","quote":"我长期偏好中文报告"}]}'
    return { text, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' }
  } }
  const host = await createHost({ root: path.join(f.root, 'background'), cwd: f.cwd, provider, config: ConfigSchema.parse({}),
    memoryAdapter: { async invoke() { started(); await pending; return { added: 1, engine: 'injected-lifecycle-fixture' } }, async close() {} } })
  try {
    const session = host.store.createSession(f.cwd)
    await host.agent.run(session, '我长期偏好中文报告，回复收到即可', new AbortController().signal)
    await observing
    assert.equal(host.store.latestTask(session)!.status, 'completed')
    const unlock = host.store.acquire(session); unlock()
    assert.equal(host.agent.memory.list().length, 0)
    release(); await host.flushMemory()
    const receipt = host.store.db.prepare('SELECT status,result FROM memory_jobs').get()!
    assert.equal(receipt.status, 'completed'); assert.ok(String(receipt.result).includes('injected-lifecycle-fixture'))
  } finally { release(); await host.close(); await f.close() }
})

test('Responses truncation is explicit and a missing/failed terminal receipt preserves nullable usage', async () => {
  let mode = 'length'
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: '{"partial":' })}\n\n`)
    if (mode === 'length') res.write(`data: ${JSON.stringify({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 10, output_tokens: 3 } } })}\n\n`)
    if (mode === 'failed') res.write(`data: ${JSON.stringify({ type: 'response.failed', response: { status: 'failed', usage: { input_tokens: 8, output_tokens: 2 } } })}\n\n`)
    res.end()
  }); await listenHttp(server)
  try {
    const provider = new ResponsesProvider(ConfigSchema.parse({ apiKey: 'fixture', baseUrl: `http://127.0.0.1:${(server.address() as any).port}`, protocol: 'responses' }))
    const first = await provider.complete([], new AbortController().signal, () => {})
    assert.equal(first.finishReason, 'length'); assert.equal(first.text, '{"partial":')
    mode = 'missing'; await assert.rejects(provider.complete([], new AbortController().signal, () => {}), /without a terminal receipt/)
    mode = 'failed'; await assert.rejects(provider.complete([], new AbortController().signal, () => {}), (error: any) => error.receivedUsage.inputTokens === 8)
  } finally { server.close(); await once(server, 'close') }
})

test('MCP inline image bytes become a file reference rather than base64 in the task ledger', async () => {
  const f = await fixture()
  try {
    const bytes = Buffer.from('89504e470d0a1a0a00000000', 'hex'), input = { content: [{ type: 'image', mimeType: 'image/png', data: bytes.toString('base64') }, { type: 'text', text: 'original result' }] }
    const result = await mcpMedia(input, { cwd: f.cwd, logDirectory: f.root, callId: 'original-call', signal: new AbortController().signal })
    assert.equal(result.media.length, 1)
    assert.ok(!JSON.stringify(result.output).includes(bytes.toString('base64')))
    assert.equal(result.media[0]!.source, 'call:original-call')
  } finally { await f.close() }
})
