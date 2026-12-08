import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Agent } from '../src/core/agent.ts'
import { Store } from '../src/storage.ts'
import { Registry } from '../src/tools/registry.ts'
import type { Provider, Event } from '../src/contracts.ts'

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'runweft-model-recovery-')), store = new Store(root), registry = new Registry()
  return { store, registry, session: store.createSession(root), async close() { store.close(); await rm(root, { recursive: true, force: true }) } }
}
test('transient model transport failure retries only unexecuted generation and retains nullable usage', async () => {
  const f = await fixture(), events: Event[] = []
  try {
    let calls = 0
    const provider: Provider = { async complete(_m, _s, delta) {
      if (_m[0]?.content.includes('PURPOSE: answer_admission')) {
        const text = JSON.stringify({ answerOnly: true, explanation: 'Hello' }); delta(text)
        return { text, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
      }
      if (++calls === 1) throw new TypeError('fetch failed')
      const text = JSON.stringify({ type: 'answer', text: 'Hello', artifacts: [] }); delta(text)
      return { text, finishReason: 'stop', usage: { inputTokens: 5, outputTokens: 3 } }
    } }
    await new Agent({ store: f.store, registry: f.registry, provider, emit: e => events.push(e) }).run(f.session, 'Say hello', new AbortController().signal)
    assert.equal(calls, 2)
    assert.equal(events.filter(e => e.type === 'model.recovering').length, 1)
    assert.deepEqual(f.store.db.prepare("SELECT status FROM calls WHERE name='decision' ORDER BY rowid").all().map(row => row.status), ['failed', 'succeeded'])
    assert.equal(events.filter(e => e.type === 'model.usage')[0]!.data.inputTokens, null)
    assert.equal(events.filter(e => e.type === 'tool.started').length, 0)
  } finally { await f.close() }
})
test('user stop during model recovery prevents a retry and preserves the failed exchange', async () => {
  const f = await fixture(), controller = new AbortController()
  try {
    let calls = 0
    const provider: Provider = { async complete() { calls++; throw new TypeError('fetch failed') } }
    await new Agent({ store: f.store, registry: f.registry, provider, emit: event => { if (event.type === 'model.recovering') controller.abort() } })
      .run(f.session, 'Stop on network recovery', controller.signal)
    assert.equal(calls, 1)
    assert.equal(f.store.latestTask(f.session)?.status, 'stopped')
    assert.equal(f.store.db.prepare('SELECT status FROM calls').get()!.status, 'failed')
  } finally { await f.close() }
})

test('a usage receipt received before a transport failure remains recorded', async () => {
  const f = await fixture(), events: Event[] = []
  try {
    let calls = 0
    const provider: Provider = { async complete(_m, _s, delta) {
      if (_m[0]?.content.includes('PURPOSE: answer_admission')) {
        const text = JSON.stringify({ answerOnly: true, explanation: 'Hello' }); delta(text)
        return { text, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
      }
      if (++calls === 1) throw Object.assign(new TypeError('fetch failed'), { receivedUsage: { inputTokens: 11, outputTokens: 4 } })
      const text = JSON.stringify({ type: 'answer', text: 'Hello', artifacts: [] }); delta(text)
      return { text, finishReason: 'stop', usage: { inputTokens: 5, outputTokens: 2 } }
    } }
    await new Agent({ store: f.store, registry: f.registry, provider, emit: e => events.push(e) }).run(f.session, 'Hello', new AbortController().signal)
    assert.deepEqual(events.filter(e => e.type === 'model.usage' && e.data.purpose === 'decision').map(e => [e.data.inputTokens, e.data.outputTokens]), [[11, 4], [5, 2]])
  } finally { await f.close() }
})
