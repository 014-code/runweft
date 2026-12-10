import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { Store } from '../src/storage.ts'
import { Ledger } from '../src/core/ledger.ts'
import { MemorySDK } from '../src/memory-sdk.ts'
import { ConfigSchema } from '../src/config.ts'
import { listenHttp } from './http-fixture.ts'
import type { Provider } from '../src/contracts.ts'

test('original Mem0/Qdrant engine extracts/verifies/recalls, replays no model requests, restarts and forgets', { skip: process.platform !== 'win32' && !(process.platform === 'linux' && process.env.RUNWEFT_MEMORY_PYTHON) }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'runweft-sdk-')), store = new Store(home), ledger = new Ledger(store)
  const session = store.createSession(home), task = store.task(session, 'Original memory engine fixture'); ledger.initialize(task.id, task.prompt)
  let modelCalls = 0, embeddingCalls = 0, failModel = false
  const provider: Provider = { async complete(messages) {
    modelCalls++
    if (failModel) throw new Error('Interrupted model fixture before a formal memory plan')
    let data: any
    try { data = JSON.parse(messages.at(-1)!.content) } catch {}
    let result: unknown
    if (data?.profile_slots && data?.candidates) {
      const message = data.messages.find((row: any) => row.role === 'user')
      if (message.content.includes('忘记')) result = { items: [], forget_requests: data.existing_memories.map((row: any) => ({ memory_id: row.id, evidence_ids: [message.id] })) }
      else { const support = data.user_evidence_history.at(-1)
        result = { items: [{ memory_id: data.candidates[0].id, action: 'activate', text: '以后默认中文回答', scope_ref: 'personal', category: 'preference', slot: 'response.language', applies_to: 'all',
          evidence_ids: [message.id], supersedes_ids: [], explicit_correction: false, memory_type: 'global_preference', durable: true, user_confirmed: true, retention_basis: 'explicit_long_term',
          support: [{ record_id: support.record_id, quote: message.content }] }], forget_requests: [] }
      }
    } else if (data?.proposals) result = { approved_indices: data.proposals.map((_: unknown, index: number) => index), reasons: [] }
    else if (data?.forget_requests) result = { approved_ids: data.forget_requests.map((row: any) => row.memory_id) }
    else if (data?.query) result = { queries: [], task_types: ['general'], applicable_profile_keys: [], suppress_profile_keys: [], relevant_memory_ids: [] }
    else if (data) result = { ok: true }
    else result = { memory: [{ text: '以后默认中文回答' }] }
    return { text: JSON.stringify(result), usage: { inputTokens: 10, outputTokens: 10 }, finishReason: 'stop' }
  } }
  const server = createServer(async (request, response) => {
    let text = ''; for await (const chunk of request) text += chunk
    const body = JSON.parse(text); assert.equal(body.input.length, 1); embeddingCalls++
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ data: [{ index: 0, embedding: [1, ...Array(7).fill(0)] }], usage: { prompt_tokens: 5 } }))
  }); await listenHttp(server)
  const config = ConfigSchema.parse({ apiKey: 'not-a-real-key', embedding: { protocol: 'openai', model: 'fixture-eight-dimensions', dimensions: 8, baseUrl: `http://127.0.0.1:${(server.address() as any).port}` } })
  let sdk = new MemorySDK(home, config, provider, store, path.resolve('.local/full-20261208'))
  const context = { session, task: task.id, signal: new AbortController().signal, emit(type: string, data: Record<string, unknown>) { store.event({ type, data, sessionId: session, taskId: task.id, time: new Date().toISOString() }) } }
  try {
    const fields = { turnId: 'remember-first', messages: [{ id: 'source-user', role: 'user', content: '请长期记住，以后默认中文回答。' }] }
    const first = await sdk.invoke('observe', fields, context)
    assert.equal(first.added, 1)
    const before = [modelCalls, embeddingCalls]
    const duplicate = await sdk.invoke('observe', fields, context)
    assert.equal(duplicate.replayed, true); assert.deepEqual([modelCalls, embeddingCalls], before)
    await sdk.close(); sdk = new MemorySDK(home, config, provider, store, path.resolve('.local/full-20261208'))
    const recalled = await sdk.invoke('recall', { query: '之前要求使用什么语言沟通？' }, context)
    assert.ok(recalled.context_text.includes('中文')); assert.equal(recalled.degraded, false)
    const secondSession = store.createSession(path.join(home, 'another-session')), secondTask = store.task(secondSession, 'Recall across sessions')
    ledger.initialize(secondTask.id, secondTask.prompt)
    const crossSession = await sdk.invoke('recall', { query: '之前要求使用什么语言沟通？' }, { ...context, session: secondSession, task: secondTask.id })
    assert.ok(crossSession.context_text.includes('中文')); assert.equal(crossSession.degraded, false)
    const list = await sdk.invoke('list', {}, context); assert.equal(list.total, 1)
    const history = await sdk.invoke('history', { memory_id: list.results[0].id }, context); assert.ok(history.history.length > 0)
    const forgotten = await sdk.invoke('observe', { turnId: 'forget-first', messages: [{ id: 'forget-user', role: 'user', content: '请忘记之前默认中文回答的偏好。' }] }, context)
    assert.equal(forgotten.forgotten, 1)
    const after = await sdk.invoke('recall', { query: '之前的语言偏好是什么？' }, context)
    assert.equal(after.items.length, 0)
    failModel = true
    await assert.rejects(sdk.invoke('observe', { turnId: 'interrupted-before-plan', messages: [{ id: 'interrupted-user', role: 'user', content: '请长期记住，以后编程示例默认使用 Python。' }] }, context))
    const exchanges = [modelCalls, embeddingCalls]
    const inspected = await sdk.invoke('inspect', { turnId: 'interrupted-before-plan' }, context)
    assert.equal(inspected.phase, 'received'); assert.equal(inspected.execution_ended, true)
    assert.equal(inspected.formal_effects, 'not_committed'); assert.equal(inspected.settled, false)
    const missing = await sdk.invoke('inspect', { turnId: 'missing-original-event' }, context)
    assert.equal(missing.formal_effects, 'unknown'); assert.equal(missing.execution_ended, false)
    assert.deepEqual([modelCalls, embeddingCalls], exchanges)
    assert.ok(modelCalls > 0 && embeddingCalls > 0)
  } finally { await sdk.close(); server.closeAllConnections(); server.close(); await once(server, 'close'); store.close(); await rm(home, { recursive: true, force: true }) }
})
