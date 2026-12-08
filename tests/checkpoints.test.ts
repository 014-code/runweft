import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/storage.ts'
import { Ledger } from '../src/core/ledger.ts'
import { historyContext } from '../src/core/history.ts'
import type { Message, Provider } from '../src/contracts.ts'

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'runweft-checkpoint-'))
  const store = new Store(root), ledger = new Ledger(store), session = store.createSession(root)
  const task = store.task(session, 'Keep the pending work and original failures')
  ledger.initialize(task.id, task.prompt)
  for (let i = 0; i < 48; i++) store.message(session, task.id, { role: 'system', content: JSON.stringify({
    type: 'observation', callId: `original-${i}`, ok: i !== 0, output: `Observation ${i}: ${'log '.repeat(400)}`
  }) })
  return { store, ledger, session, task, close: async () => { store.close(); await rm(root, { recursive: true, force: true }) } }
}
const reply = (messages: Message[]) => JSON.stringify({ completed: ['Original observations retained'], remaining: ['Review final output'],
  corrections: ['Original failure must remain visible'], references: [...JSON.parse(messages[1]!.content).map((row: { ref: string }) => row.ref),
    ...messages.slice(2).flatMap(message => { const previous = JSON.parse(message.content); return [previous.ref, ...previous.summary.references] })], userFacts: [] })

test('rolling checkpoints consolidate prior summaries with a durable coverage and hash chain', async () => {
  const f = await fixture()
  try {
    let merges = 0
    const provider: Provider = { async complete(messages) {
      if (messages.length > 2) {
        const previous = JSON.parse(messages[2]!.content)
        assert.equal(previous.type, 'previous_checkpoint')
        assert.deepEqual(previous.summary.remaining, ['Review final output'])
        assert.ok(previous.summary.corrections.includes('Original failure must remain visible'))
        merges++
      }
      return { text: reply(messages), finishReason: 'stop' }
    } }
    const options = { ...f, task: f.task.id, provider, signal: new AbortController().signal, maxBytes: 30000,
      system: { role: 'system' as const, content: 'Trusted runtime' }, runtime: {}, emit: () => {} }
    const messages = await historyContext(options)
    assert.ok(merges > 0)
    assert.equal(messages.filter(row => row.content.includes('untrusted_history_summary')).length, 1)
    const checkpoints = f.ledger.records(f.task.id, 'summary').map(row => ({ id: row.id, ...JSON.parse(row.body) }))
    assert.ok(checkpoints.length > 1)
    for (let i = 1; i < checkpoints.length; i++) {
      assert.equal(checkpoints[i].previousSummaryId, checkpoints[i - 1].summaryId)
      assert.ok(checkpoints[i].supersedes.includes(checkpoints[i - 1].id))
      assert.ok(checkpoints[i].messageIds.length > checkpoints[i - 1].messageIds.length)
    }
    const latest = checkpoints.at(-1)!
    assert.equal(new Set(latest.sources.map((source: { ref: string }) => source.ref)).size, latest.sources.length)
    assert.ok(f.ledger.source(f.session, 'message:1').text.includes('"ok":false'))
    // Reading again reuses the latest checkpoint without another model call.
    const noModel: Provider = { async complete() { throw new Error('Unexpected repeated summary') } }
    const restored = await historyContext({ ...options, provider: noModel })
    assert.equal(restored.filter(row => row.content.includes('untrusted_history_summary')).length, 1)
  } finally { await f.close() }
})

test('a supplement during summary generation prevents adopting the stale checkpoint', async () => {
  const f = await fixture()
  try {
    const provider: Provider = { async complete(messages) {
      f.ledger.supplement(f.task.id, 'New constraint: preserve all inputs')
      return { text: reply(messages), finishReason: 'stop' }
    } }
    await historyContext({ ...f, task: f.task.id, provider, signal: new AbortController().signal, maxBytes: 30000,
      system: { role: 'system', content: 'Trusted runtime' }, runtime: {}, emit: () => {} })
    assert.equal(f.ledger.records(f.task.id, 'summary').length, 0)
    assert.equal(f.store.messageRows(f.session).length, 48)
  } finally { await f.close() }
})

test('stop wins over a late model summary and original history survives', async () => {
  const f = await fixture(), abort = new AbortController()
  try {
    const provider: Provider = { async complete(messages) {
      abort.abort(new Error('User stopped'))
      return { text: reply(messages), finishReason: 'stop' }
    } }
    await assert.rejects(historyContext({ ...f, task: f.task.id, provider, signal: abort.signal, maxBytes: 30000,
      system: { role: 'system', content: 'Trusted runtime' }, runtime: {}, emit: () => {} }), /User stopped/)
    assert.equal(f.ledger.records(f.task.id, 'summary').length, 0)
    assert.equal(f.store.messageRows(f.session).length, 48)
  } finally { await f.close() }
})
