import { listenHttp } from './http-fixture.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, symlink, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Store } from '../src/storage.ts'
import { Ledger } from '../src/core/ledger.ts'
import { Registry } from '../src/tools/registry.ts'
import { registerFileTools } from '../src/tools/files.ts'
import { registerMedia } from '../src/tools/media.ts'
import { registerMemory } from '../src/tools/memory.ts'
import { AccessPolicy } from '../src/permissions.ts'
import { mediaReference } from '../src/media.ts'
import { serializeMessages } from '../src/providers/messages.ts'
import { ConfigSchema } from '../src/config.ts'
import { admitInput } from '../src/providers/capacity.ts'
import { ResponsesProvider } from '../src/providers/responses.ts'
import { MemoryStore } from '../src/memory.ts'
import { exportSession, importSession, deleteSession, renameSession } from '../src/sessions.ts'
import { historyContext } from '../src/core/history.ts'
import type { Provider, ToolContext, Message } from '../src/contracts.ts'

const image = Buffer.from('89504e470d0a1a0a00000000', 'hex')
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'runweft-migration-')), cwd = path.join(root, 'work')
  await mkdir(cwd)
  const store = new Store(path.join(root, 'state')), ledger = new Ledger(store), session = store.createSession(cwd)
  const task = store.task(session, 'Remember my report preference'); ledger.initialize(task.id, task.prompt)
  const memory = new MemoryStore(store), registry = new Registry(), policy = new AccessPolicy(store.root, cwd)
  registry.policy = policy; registerFileTools(registry); registerMedia(registry, 100000); registerMemory(registry, memory, ledger)
  const context: ToolContext = { cwd, logDirectory: root, taskId: task.id, sessionId: session, callId: 'test-call', signal: new AbortController().signal }
  return { root, cwd, store, ledger, session, task, memory, registry, policy, context, close: async () => { store.close(); await rm(root, { recursive: true, force: true }) } }
}
const never: Provider = { async complete() { throw new Error('Unexpected model request') } }
const summaryProvider: Provider = { async complete(messages) {
  const refs = JSON.parse(messages[1]!.content).map((row: any) => row.ref)
  return { text: JSON.stringify({ completed: ['Read old logs'], remaining: ['Keep pending request'], corrections: [], references: refs, userFacts: [] }), usage: { inputTokens: 4, outputTokens: 3 }, finishReason: 'stop' }
} }

test('known model media is ready with ordinary credentials, while unknown capabilities are explicit', () => {
  assert.deepEqual(ConfigSchema.parse({ model: 'doubao-seed-2-1-pro-260628' }).inputTypes, ['image', 'video'])
  assert.deepEqual(ConfigSchema.parse({}).inputTypes, ['image'])
  assert.deepEqual(ConfigSchema.parse({ model: 'unknown-model' }).inputTypes, [])
  assert.deepEqual(ConfigSchema.parse({ inputTypes: [] }).inputTypes, [])
})

test('media file versions are persisted without bytes, serialized by protocol, and changes rejected', async () => {
  const f = await fixture()
  try {
    const file = path.join(f.cwd, 'image.png'); await writeFile(file, image)
    const media = await mediaReference(file, 'human', 1000)
    f.store.message(f.session, f.task.id, { role: 'user', content: 'Describe it', media: [media] })
    assert.equal(f.store.messageRows(f.session)[0]!.media![0]!.sha256, media.sha256)
    const config = ConfigSchema.parse({ inputTypes: ['image'] })
    const chat = await serializeMessages(f.store.messages(f.session), config)
    assert.equal((chat[0]!.content as any[])[1].type, 'image_url')
    const responses = await serializeMessages(f.store.messages(f.session), { ...config, protocol: 'responses' })
    assert.equal((responses[0]!.content as any[])[1].type, 'input_image')
    await writeFile(file, Buffer.concat([image, Buffer.from('replacement')]))
    await assert.rejects(serializeMessages(f.store.messages(f.session), config), /changed since selection/)
    assert.ok(!JSON.stringify(f.store.messageRows(f.session)).includes(image.toString('base64')))
  } finally { await f.close() }
})

test('read_media observations feed real media into context and latest version replaces earlier selection', async () => {
  const f = await fixture()
  try {
    const file = path.join(f.cwd, 'frame.png'); await writeFile(file, Buffer.concat([image, Buffer.from('first')]))
    const tool = f.registry.get('read_media'), first = await tool.execute({ path: file }, f.context)
    f.store.message(f.session, f.task.id, { role: 'system', content: JSON.stringify({ type: 'observation', ...first }) })
    await writeFile(file, Buffer.concat([image, Buffer.from('second')]))
    const second = await tool.execute({ path: file }, f.context)
    f.store.message(f.session, f.task.id, { role: 'system', content: JSON.stringify({ type: 'observation', ...second }) })
    const messages = await historyContext({ ...f, provider: never, task: f.task.id, signal: f.context.signal, maxBytes: 50000,
      system: { role: 'system', content: 'Trusted runtime' }, runtime: {}, emit: () => {} })
    const selected = messages.flatMap(row => row.media ?? [])
    assert.equal(selected.length, 1); assert.equal(selected[0]!.sha256, second.media![0]!.sha256)
    const nextTask = f.store.task(f.session, 'Unrelated task'); f.ledger.initialize(nextTask.id, nextTask.prompt)
    const next = await historyContext({ ...f, provider: never, task: nextTask.id, signal: f.context.signal, maxBytes: 50000,
      system: { role: 'system', content: 'Trusted runtime' }, runtime: {}, emit: () => {} })
    assert.equal(next.flatMap(row => row.media ?? []).length, 0)
  } finally { await f.close() }
})

test('capacity admits the actual sending view and rejects unsupported/oversized required media', async () => {
  const config = ConfigSchema.parse({ contextWindow: 20000, maxInputTokens: 14000, maxOutputTokens: 2000, inputTypes: ['image'], mediaTokenReserve: 5000 })
  const media = { path: 'image.png', sha256: 'a'.repeat(64), source: 'human', bytes: 5, mime: 'image/png', kind: 'image' as const }
  const messages: Message[] = [{ role: 'user', content: '中文'.repeat(500), media: [media] }]
  const result = admitInput(messages, config, 2000)
  assert.equal(result.mediaTokensEstimate, 5000); assert.equal(result.inputLimit, 14000)
  assert.throws(() => admitInput(messages, { ...config, inputTypes: [] }, 2000), /does not accept image/)
  assert.throws(() => admitInput([{ ...messages[0]!, content: 'x'.repeat(40000) }], config, 2000), /exceeds capacity/)
})

test('audio and video use explicit provider media parts rather than disappearing from text', async () => {
  const f = await fixture()
  try {
    await writeFile(path.join(f.cwd, 'media.wav'), Buffer.from('RIFF0000WAVE0000'))
    await writeFile(path.join(f.cwd, 'media.mp4'), Buffer.from('0000ftyp0000'))
    const audio = await mediaReference(path.join(f.cwd, 'media.wav'), 'human', 100), video = await mediaReference(path.join(f.cwd, 'media.mp4'), 'human', 100)
    const config = ConfigSchema.parse({ inputTypes: ['audio', 'video'] })
    const chat = await serializeMessages([{ role: 'user', content: 'inspect', media: [audio, video] }], config)
    assert.deepEqual((chat[0]!.content as any[]).slice(1).map(p => p.type), ['input_audio', 'video_url'])
    await assert.rejects(serializeMessages([{ role: 'user', content: 'inspect', media: [audio] }], { ...config, protocol: 'responses' }), /Responses audio/)
    const response = await serializeMessages([{ role: 'user', content: 'inspect', media: [video] }], { ...config, protocol: 'responses' })
    assert.equal((response[0]!.content as any[])[1].type, 'input_video')
  } finally { await f.close() }
})

test('restricted paths reject sibling/parent/symlink escapes and revoked media', async () => {
  const f = await fixture()
  try {
    await writeFile(path.join(f.root, 'outside.txt'), 'private')
    f.policy.save({ mode: 'restricted', readRoots: [f.cwd], writeRoots: [f.cwd] })
    await assert.rejects(f.registry.get('read_file').execute({ path: '../outside.txt', offset: 0, limit: 100 }, f.context), /Permission denied/)
    await symlink(f.root, path.join(f.cwd, 'escape'), 'junction')
    assert.throws(() => f.policy.assertPath('escape/outside.txt'), /Permission denied/)
    assert.throws(() => f.policy.assertPath('../work-other/new.txt', true), /Permission denied/)
    const file = path.join(f.cwd, 'image.png'); await writeFile(file, image)
    const media = await mediaReference(file, 'human', 100, f.policy), old = f.registry.catalog()
    f.policy.save({ mode: 'restricted', readRoots: [], writeRoots: [] })
    assert.notDeepEqual(f.registry.catalog(), old)
    await assert.rejects(serializeMessages([{ role: 'user', content: 'inspect', media: [media] }], ConfigSchema.parse({ inputTypes: ['image'] }), f.policy), /Permission denied/)
  } finally { await f.close() }
})

test('command grants are explicit OS capabilities and inspectors require only original read authority', async () => {
  const f = await fixture()
  try {
    const original = f.registry.get('write_file')
    await original.execute({ path: 'written.txt', text: 'original', overwrite: false }, f.context)
    f.policy.save({ mode: 'restricted', readRoots: [f.cwd], commands: [process.execPath] })
    const fake = { ...original, name: 'exec' }
    assert.throws(() => f.policy.authorize(fake, { program: 'pwsh' }, f.context), /not granted/)
    f.policy.authorize(fake, { program: process.execPath }, f.context)
    const result = await f.registry.get('write_file').inspect!({ path: 'written.txt', text: 'original' }, f.context)
    assert.equal((result.output as any).matchesOriginalWrite, true)
    await assert.rejects(f.registry.get('write_file').execute({ path: 'new.txt', text: 'x', overwrite: false }, f.context), /Permission denied/)
  } finally { await f.close() }
})

test('relative grants keep their original directory authority when opening another workspace', async () => {
  const f = await fixture()
  try {
    f.policy.save({ mode: 'restricted', readRoots: ['.'] })
    assert.deepEqual(f.policy.current().readRoots, [f.cwd])
    const other = new AccessPolicy(f.store.root, f.root)
    assert.throws(() => other.assertPath('outside.txt'), /Permission denied/)
    assert.equal(other.assertPath(path.join(f.cwd, 'allowed.txt')), path.join(f.cwd, 'allowed.txt'))
  } finally { await f.close() }
})

test('memory add/update/forget require latest explicit user source and survive a new session', async () => {
  const f = await fixture()
  try {
    f.store.message(f.session, f.task.id, { role: 'user', content: '请记住：我偏好中文报告' })
    const write = f.registry.get('memory_observe'), result = await write.execute({ operation: 'add', text: '我偏好中文报告', source: { ref: 'message:1', quote: '请记住' } }, f.context)
    const id = (result.output as any).id
    const other = f.store.createSession(f.cwd), task = f.store.task(other, 'Prepare report'); f.ledger.initialize(task.id, task.prompt)
    const recalled = await f.registry.get('memory_recall').execute({ query: '中文' }, { ...f.context, sessionId: other, taskId: task.id })
    assert.equal((recalled.output as any).memories[0].id, id)
    f.store.message(f.session, f.task.id, { role: 'user', content: '请更新记忆：我偏好英文报告' })
    await assert.rejects(write.execute({ operation: 'update', targetId: id, text: '我偏好英文报告', source: { ref: 'message:1', quote: '请记住' } }, f.context), /latest explicit/)
    await write.execute({ operation: 'update', targetId: id, text: '我偏好英文报告', source: { ref: 'message:2', quote: '请更新记忆' } }, f.context)
    assert.equal(f.memory.list()[0]!.version, 2)
    f.store.message(f.session, f.task.id, { role: 'user', content: '请忘记我偏好英文报告这条记忆' })
    await write.execute({ operation: 'forget', targetId: id, source: { ref: 'message:3', quote: '请忘记' } }, f.context)
    assert.equal(f.memory.recall('报告').length, 0)
    f.ledger.append(task.id, 'memory_policy', { disabled: true })
    await assert.rejects(f.registry.get('memory_recall').execute({ query: '报告' }, { ...f.context, sessionId: other, taskId: task.id }), /disabled/)
  } finally { await f.close() }
})

test('post-delivery observations preserve provenance and forgetting blocks late resurrection', async () => {
  const f = await fixture()
  try {
    f.store.message(f.session, f.task.id, { role: 'user', content: '我长期使用中文报告' }); f.store.setStatus(f.task.id, 'completed')
    const candidate = { ref: 'message:1', quote: '我长期使用中文报告' }
    const job = f.memory.enqueue(f.task.id, f.session, [candidate])!
    const provider: Provider = { async complete() { return { text: '{"accepted":[0]}', usage: { inputTokens: 5, outputTokens: 2 }, finishReason: 'stop' } } }
    const options = { ledger: f.ledger, provider, signal: f.context.signal, maxBytes: 50000, emit: () => {} }
    await f.memory.drain(options)
    assert.equal(f.memory.list()[0]!.quote, candidate.quote)
    assert.equal(f.store.db.prepare('SELECT status FROM memory_jobs WHERE id=?').get(job)!.status, 'completed')
    const old = f.memory.enqueue(f.task.id, f.session, [candidate])!
    f.memory.forget(f.memory.list()[0]!.id)
    await f.memory.drain({ ...options, provider: never })
    assert.equal(f.memory.list().length, 0)
    assert.equal(f.store.db.prepare('SELECT status FROM memory_jobs WHERE id=?').get(old)!.status, 'ignored')
  } finally { await f.close() }
})

test('a forget while observation model is running wins, and dispatched jobs are never replayed', async () => {
  const f = await fixture()
  try {
    f.store.message(f.session, f.task.id, { role: 'user', content: '中文是我的报告偏好' }); f.store.setStatus(f.task.id, 'completed')
    const id = f.memory.put('old preference', { ref: 'message:1', quote: '中文', session: f.session, task: f.task.id })
    f.memory.enqueue(f.task.id, f.session, [{ ref: 'message:1', quote: '中文是我的报告偏好' }])
    const provider: Provider = { async complete() { f.memory.forget(id); return { text: '{"accepted":[0]}', usage: { inputTokens: 5, outputTokens: 2 }, finishReason: 'stop' } } }
    await f.memory.drain({ ledger: f.ledger, provider, signal: f.context.signal, maxBytes: 50000, emit: () => {} })
    assert.equal(f.memory.list().length, 0)
    const queued = f.memory.enqueue(f.task.id, f.session, [{ ref: 'message:1', quote: '中文' }])!
    f.store.db.prepare("UPDATE memory_jobs SET status='dispatched' WHERE id=?").run(queued)
    await f.memory.drain({ ledger: f.ledger, provider: never, signal: f.context.signal, maxBytes: 50000, emit: () => {} })
    assert.equal(f.store.db.prepare('SELECT status FROM memory_jobs WHERE id=?').get(queued)!.status, 'dispatched')
  } finally { await f.close() }
})

test('session archive roundtrip preserves identities, unresolved receipts, and never resumes jobs', async () => {
  const f = await fixture(), targetRoot = await mkdtemp(path.join(os.tmpdir(), 'runweft-import-')), target = new Store(targetRoot)
  try {
    renameSession(f.store, f.session, '中文任务')
    f.store.message(f.session, f.task.id, { role: 'user', content: 'Keep original' })
    const call = f.store.beginCall(f.task.id, 'tool', 'remote_write', { resource: 'original' })
    f.store.endCall(call, 'unknown', { unknown: true })
    f.ledger.append(f.task.id, 'attempt', { callId: call, effect: 'external' })
    f.memory.enqueue(f.task.id, f.session, [{ ref: 'message:1', quote: 'Keep original' }])
    const archive = exportSession(f.store, f.session)
    assert.equal(importSession(target, archive), f.session)
    assert.equal(target.unknown(f.session)[0]!.id, call)
    assert.equal(target.latestTask(f.session)!.status, 'interrupted')
    assert.equal(target.sessions()[0]!.name, '中文任务')
    assert.equal(target.db.prepare('SELECT status FROM memory_jobs').get()!.status, 'imported')
    assert.equal(target.messageRows(f.session)[0]!.content, 'Keep original')
    assert.throws(() => deleteSession(target, f.session), /unresolved/)
    assert.throws(() => importSession(target, archive), /already exists/)
    const corrupt = structuredClone(archive); corrupt.tables.messages[0]!.content = 'changed'
    assert.throws(() => importSession(target, corrupt), /integrity/)
    assert.equal(target.messageRows(f.session)[0]!.content, 'Keep original')
  } finally { target.close(); await f.close(); await rm(targetRoot, { recursive: true, force: true }) }
})

test('deleting a settled session preserves actual user files and independent memories', async () => {
  const f = await fixture()
  try {
    await writeFile(path.join(f.cwd, 'delivery.txt'), 'delivery')
    f.store.message(f.session, f.task.id, { role: 'user', content: 'Keep file' }); f.store.setStatus(f.task.id, 'completed')
    f.memory.put('Chinese reports', { ref: 'message:1', quote: 'Keep file', session: f.session, task: f.task.id })
    deleteSession(f.store, f.session)
    assert.equal(f.store.sessions().length, 0); assert.equal(f.memory.list().length, 1)
    assert.equal(await readFile(path.join(f.cwd, 'delivery.txt'), 'utf8'), 'delivery')
    assert.equal(f.store.db.prepare('PRAGMA foreign_key_check').all().length, 0)
  } finally { await f.close() }
})

test('long histories compact within a model-derived text budget while preserving required input', async () => {
  const f = await fixture()
  try {
    f.store.message(f.session, f.task.id, { role: 'user', content: 'Never overwrite originals' })
    for (let i = 0; i < 60; i++) f.store.message(f.session, f.task.id, { role: 'system', content: JSON.stringify({ type: 'observation', ok: true, output: `row-${i}: ${'old log '.repeat(200)}` }) })
    const messages = await historyContext({ ...f, task: f.task.id, provider: { ...summaryProvider, contextBudget: () => 28000 }, signal: f.context.signal,
      maxBytes: 180000, system: { role: 'system', content: 'Trusted runtime' }, runtime: { goal: 'Keep original' }, emit: () => {} })
    assert.ok(Buffer.byteLength(JSON.stringify(messages)) <= 28000)
    assert.ok(messages.some(row => row.content.includes('Never overwrite originals')))
    assert.equal(f.store.messageRows(f.session).length, 61)
  } finally { await f.close() }
})

test('Responses streams actual output, provider identity and detailed nullable usage', async () => {
  const server = createServer(async (req, res) => {
    assert.equal(req.url, '/v1/responses')
    let body = ''; for await (const part of req) body += part
    const input = JSON.parse(body); assert.equal(input.store, false); assert.equal(input.input[0].content, 'hello')
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const events = [{ type: 'response.output_text.delta', delta: '{"answer":' }, { type: 'response.completed', response: {
      id: 'response-original', status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"answer":"中文"}' }] }],
      usage: { input_tokens: 12, output_tokens: 7, input_tokens_details: { cached_tokens: 3 }, output_tokens_details: { reasoning_tokens: 2 } }
    } }]
    for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`)
    res.end()
  })
  await listenHttp(server)
  try {
    const provider = new ResponsesProvider(ConfigSchema.parse({ apiKey: 'fixture', protocol: 'responses', baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1` }))
    let streamed = ''
    const result = await provider.complete([{ role: 'user', content: 'hello' }], new AbortController().signal, delta => streamed += delta)
    assert.equal(streamed, '{"answer":"中文"}'); assert.equal(result.requestId, 'response-original')
    assert.equal(result.usage.cachedInputTokens, 3); assert.equal(result.usage.reasoningTokens, 2)
    assert.equal(provider.identity.protocol, 'responses')
  } finally { server.close(); await once(server, 'close') }
})
