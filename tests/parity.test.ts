import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { Store } from '../src/storage.ts'
import { Agent } from '../src/core/agent.ts'
import { Registry, defineTool } from '../src/tools/registry.ts'
import { registerFileTools } from '../src/tools/files.ts'
import { historyContext } from '../src/core/history.ts'
import { Ledger } from '../src/core/ledger.ts'
import { reconcile } from '../src/core/recovery.ts'
import { registerSkills } from '../src/tools/skills.ts'
import { mkdir } from 'node:fs/promises'
import { activeDirectives, applyDirective } from '../src/core/directives.ts'
import { matchesEvidence } from '../src/core/evidence.ts'
import type { Event, Message, Provider } from '../src/contracts.ts'

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'runweft-parity-')), store = new Store(path.join(root, 'state'))
  const registry = new Registry(); registerFileTools(registry)
  const session = store.createSession(root), events: Event[] = []
  return { root, store, registry, session, events, close: async () => { store.close(); await rm(root, { recursive: true, force: true }) } }
}
function scripted(actions: unknown[], review?: (request: any) => unknown): Provider {
  let cursor = 0
  return { async complete(messages, _signal, delta) {
    if (messages[0]?.content.includes('PURPOSE: answer_admission')) {
      const text = JSON.stringify({ answerOnly: true, explanation: 'Fixture plain answer' }); delta(text)
      return { text, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
    }
    let value: unknown
    if (messages[0]?.content.includes('PURPOSE: verification')) {
      const request = JSON.parse(messages[1]!.content)
      const observed = request.evidence.findLast((e: any) => e.body.ok && !e.body.unknown && !['artifact_register', 'runtime_status', 'history_read'].includes(e.body.name))
      value = review ? review(request) : { passed: true, feedback: 'Fixture reviewer', criteria: request.goal.criteria.map((c: any) => ({ id: c.id, passed: true, evidence: [{ ref: observed.ref, quote: JSON.stringify(observed.body.output).slice(0, 20) }] })) }
    } else {
      if (cursor >= actions.length) throw new Error('Unexpected decision call')
      value = actions[cursor++]
      if (typeof value === 'function') value = value(messages)
    }
    const text = JSON.stringify(value); delta(text)
    return { text, finishReason: 'stop', usage: { inputTokens: 7, outputTokens: 3 } }
  } }
}

test('clarification and answer continue the original task and increment input revision', async () => {
  const f = await fixture()
  try {
    const agent = new Agent({ store: f.store, registry: f.registry, provider: scripted([
      { type: 'ask', text: 'Which color?' }, { type: 'answer', text: 'Blue', artifacts: [] }
    ]) })
    await agent.run(f.session, 'Choose the color I supply', new AbortController().signal)
    const task = f.store.latestTask(f.session)!
    await agent.run(f.session, 'Blue', new AbortController().signal)
    assert.equal(f.store.latestTask(f.session)!.id, task.id)
    assert.equal(agent.ledger.state(task.id).input_revision, 2)
    assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM tasks').get()!.n, 1)
  } finally { await f.close() }
})

test('a supplement during model I/O invalidates the old candidate before tool execution', async () => {
  const f = await fixture()
  try {
    let turn = 0, agent: Agent
    const provider: Provider = { async complete(_messages, _signal, delta) {
      if (_messages[0]?.content.includes('PURPOSE: answer_admission')) {
        const text = JSON.stringify({ answerOnly: true, explanation: 'No file was created' }); delta(text)
        return { text, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
      }
      if (turn++ === 0) agent.supplement(f.session, 'Do not create any file')
      const text = JSON.stringify(turn === 1 ? { type: 'tool', name: 'write_file', args: { path: 'stale.txt', text: 'must not execute' } }
        : { type: 'answer', text: 'No file created', artifacts: [] })
      delta(text); return { text, finishReason: 'stop', usage: { inputTokens: null, outputTokens: null } }
    } }
    agent = new Agent({ store: f.store, registry: f.registry, provider, emit: e => f.events.push(e) })
    await agent.run(f.session, 'Create a file', new AbortController().signal)
    await assert.rejects(readFile(path.join(f.root, 'stale.txt')), /ENOENT/)
    assert.ok(f.events.some(e => e.type === 'decision.rejected' && String(e.data.reason).includes('stale')))
  } finally { await f.close() }
})

test('goal sources require exact user quotes and retain original constraints', async () => {
  const f = await fixture()
  try {
    const task = f.store.task(f.session, 'Keep the original file'), ledger = new Ledger(f.store)
    ledger.initialize(task.id, task.prompt)
    const goal = { description: 'New label', constraints: [], criteria: [{ id: 'c', description: 'Read the file' }], sources: [{ ref: `task:${task.id}`, quote: 'invented' }] }
    assert.throws(() => ledger.updateGoal(task.id, goal, f.session), /exactly/)
    goal.sources[0]!.quote = 'original file'
    ledger.updateGoal(task.id, goal, f.session)
    assert.ok(JSON.parse(ledger.state(task.id).goal).constraints.includes(task.prompt))
    assert.equal(ledger.state(task.id).goal_revision, 2)
  } finally { await f.close() }
})

test('artifact changed after registration is rejected and cannot be silently delivered', async () => {
  const f = await fixture()
  try {
    const provider = scripted([
      { type: 'tool', name: 'write_file', args: { path: 'result.txt', text: 'original' } },
      async () => {},
    ])
    let turn = 0
    const wrapped: Provider = { async complete(messages, signal, delta, options) {
      if (turn++ === 1) {
        await writeFile(path.join(f.root, 'result.txt'), 'changed outside the recorded operation')
        const text = JSON.stringify({ type: 'answer', text: 'Done', artifacts: ['result.txt'] }); delta(text)
        return { text, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
      }
      if (turn === 3) {
        const text = JSON.stringify({ type: 'ask', text: 'The file changed; inspect first?' }); delta(text)
        return { text, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
      }
      return provider.complete(messages, signal, delta, options)
    } }
    await new Agent({ store: f.store, registry: f.registry, provider: wrapped, emit: e => f.events.push(e) }).run(f.session, 'Write result', new AbortController().signal)
    assert.ok(f.events.some(e => e.type === 'delivery.rejected' && String(e.data.reason).includes('changed')))
    assert.equal(f.store.latestTask(f.session)?.status, 'waiting')
  } finally { await f.close() }
})

test('independent delivery review rejects invented/cross-task evidence before completion', async () => {
  const f = await fixture()
  let reviews = 0
  try {
    await new Agent({ store: f.store, registry: f.registry, emit: e => f.events.push(e), provider: scripted([
      { type: 'tool', name: 'write_file', args: { path: 'actual.txt', text: 'actual' } },
      { type: 'answer', text: 'Done', artifacts: ['actual.txt'] },
      { type: 'ask', text: 'Need real evidence' }
    ], request => ++reviews === 1
      ? { passed: true, feedback: 'Invalid success', criteria: request.goal.criteria.map((c: any) => ({ id: c.id, passed: true, evidence: [{ ref: 'record:invented', quote: 'actual' }] })) }
      : { passed: false, feedback: 'Missing actual evidence', criteria: request.goal.criteria.map((c: any) => ({ id: c.id, passed: false, evidence: [] })) })
    }).run(f.session, 'Create actual', new AbortController().signal)
    assert.ok(f.events.some(e => e.type === 'verification.repairing' && String(e.data.reason).includes('invented')))
    assert.ok(!f.events.some(e => e.type === 'task.completed'))
  } finally { await f.close() }
})

test('history summaries are durable, source-bound and originals can be read after compaction', async () => {
  const f = await fixture()
  try {
    const task = f.store.task(f.session, 'Retain constraints'), ledger = new Ledger(f.store)
    ledger.initialize(task.id, task.prompt)
    f.store.message(f.session, task.id, { role: 'user', content: 'Never overwrite the inputs' })
    for (let i = 0; i < 40; i++) f.store.message(f.session, task.id, { role: 'system', content: JSON.stringify({ type: 'observation', callId: `call-${i}`, ok: true, output: 'log '.repeat(400) }) })
    const provider: Provider = { async complete(messages, _signal, delta) {
      assert.ok(messages[0]!.content.includes('history_summary'))
      const sources = JSON.parse(messages[1]!.content)
      const text = JSON.stringify({ completed: ['Known tool observations retained'], remaining: [], corrections: [], references: sources.map((s: any) => s.ref), userFacts: [] })
      delta(text); return { text, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
    } }
    const projected = await historyContext({ store: f.store, ledger, provider, task: task.id, session: f.session, signal: new AbortController().signal,
      maxBytes: 52000, system: { role: 'system', content: 'system' }, runtime: {}, emit: () => {} })
    assert.ok(ledger.records(task.id, 'summary').length > 0)
    assert.ok(projected.some(row => row.content.includes('Never overwrite')))
    assert.ok(ledger.source(f.session, 'message:2').text.includes('log log'))
    assert.ok(!projected.slice(1).some(row => row.role === 'system' && row.content.includes('log log')))
    assert.throws(() => ledger.source('wrong-session', 'message:2'), /cross-session/)
  } finally { await f.close() }
})

test('reconciliation requires subsequent actual readback and append-only independent approval', async () => {
  const f = await fixture()
  try {
    const ledger = new Ledger(f.store), task = f.store.task(f.session, 'Recover original write')
    ledger.initialize(task.id, task.prompt)
    const call = f.store.beginCall(task.id, 'tool', 'write_remote', { target: 'original-resource' })
    f.store.endCall(call, 'unknown', { ok: false, unknown: true, executionEnded: true, output: {} })
    ledger.observation(task.id, call, 'original', 'write_remote', {}, { ok: false, unknown: true, executionEnded: true, output: {} })
    const readback = ledger.observation(task.id, 'readback', 'inspect', 'read_resource', {}, { ok: true, output: { resource: 'original-resource', content: 'original content' } })
    const action = { type: 'reconcile' as const, callId: call, conclusion: 'committed' as const, explanation: 'read back original', evidence: [{ ref: `record:${readback.id}`, quote: 'original content' }] }
    const provider: Provider = { async complete(_m, _s, delta) { const text = JSON.stringify({ allowed: true, reason: 'Original content read back' }); delta(text); return { text, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' } } }
    await reconcile({ store: f.store, ledger, provider, task: task.id, session: f.session, signal: new AbortController().signal, maxBytes: 100000, emit: () => {} }, action)
    assert.equal(f.store.unknown(f.session).length, 0)
    assert.equal(f.store.db.prepare('SELECT status FROM calls WHERE id=?').get(call)!.status, 'unknown')
    assert.equal(ledger.records(task.id, 'resolution').length, 1)
  } finally { await f.close() }
})

test('unknown effect recovery refuses execution-end assumptions and a write replay', async () => {
  const f = await fixture()
  try {
    f.registry.add(defineTool('opaque', 'Unknown remote write', z.object({}).strict(), async () => ({ ok: false, unknown: true, output: {} }), 'external'))
    const provider = scripted([
      { type: 'tool', name: 'opaque', args: {} },
      { type: 'tool', name: 'opaque', args: {} },
      { type: 'ask', text: 'Need original result query' }
    ])
    const agent = new Agent({ store: f.store, registry: f.registry, provider, emit: e => f.events.push(e) })
    await agent.run(f.session, 'Do remote operation', new AbortController().signal)
    await agent.run(f.session, undefined, new AbortController().signal, false, { recover: true })
    assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM calls WHERE name='opaque'").get()!.n, 1)
    assert.equal(f.store.unknown(f.session).length, 1)
    assert.ok(f.events.some(e => e.type === 'decision.rejected' && String(e.data.reason).includes('Unknown effects')))
  } finally { await f.close() }
})

test('catalog change during model I/O invalidates its prepared candidate', async () => {
  const f = await fixture()
  try {
    let iteration = 0
    const provider: Provider = { async complete(_m, _s, delta) {
      if (_m[0]?.content.includes('PURPOSE: answer_admission')) {
        const text = JSON.stringify({ answerOnly: true, explanation: 'Hello' }); delta(text)
        return { text, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
      }
      iteration++
      if (iteration === 1) f.registry.add(defineTool('new_tool', 'Added while thinking', z.object({}), async () => ({ ok: true, output: {} })))
      const text = JSON.stringify({ type: 'answer', text: 'Hello', artifacts: [] }); delta(text)
      return { text, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
    } }
    await new Agent({ store: f.store, registry: f.registry, provider, emit: e => f.events.push(e) }).run(f.session, 'Hello', new AbortController().signal)
    assert.equal(iteration, 2)
    assert.ok(f.events.some(e => e.type === 'decision.rejected'))
  } finally { await f.close() }
})

test('old user facts use exact quotes, retain provenance and leave original messages readable', async () => {
  const f = await fixture()
  try {
    const ledger = new Ledger(f.store), old = f.store.task(f.session, 'Previous task')
    ledger.initialize(old.id, old.prompt)
    const user = 'Important constraint: never overwrite inputs. ' + 'background '.repeat(2000)
    f.store.message(f.session, old.id, { role: 'user', content: user })
    for (let i = 0; i < 4; i++) f.store.message(f.session, old.id, { role: 'user', content: `Recent ${i}` })
    const current = f.store.task(f.session, 'Current task'); ledger.initialize(current.id, current.prompt)
    const provider: Provider = { async complete(_m, _s, delta) {
      const text = JSON.stringify({ facts: [{ quote: 'Important constraint: never overwrite inputs.' }] }); delta(text)
      return { text, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
    } }
    const result = await historyContext({ store: f.store, ledger, provider, task: current.id, session: f.session, signal: new AbortController().signal,
      maxBytes: 100000, system: { role: 'system', content: 'system' }, runtime: { padding: 'x'.repeat(65000) }, emit: () => {} })
    assert.ok(ledger.records(current.id, 'user_facts').length)
    assert.ok(result.some(row => row.content.includes('never overwrite inputs')))
    assert.equal(ledger.source(f.session, 'message:1').text, user)
  } finally { await f.close() }
})

test('Skill discovery can refresh in the same host without erasing execution history', async () => {
  const f = await fixture()
  try {
    const root = path.join(f.root, 'skills'); await mkdir(root)
    await registerSkills(f.registry, [root])
    const context = { cwd: f.root, logDirectory: f.root, signal: new AbortController().signal }
    assert.deepEqual((await f.registry.get('skills_list').execute({}, context)).output, [])
    await mkdir(path.join(root, 'added'))
    await writeFile(path.join(root, 'added', 'SKILL.md'), '---\nname: added\ndescription: A newly installed skill\n---\nUse existing tools.')
    await f.registry.get('skills_refresh').execute({}, context)
    assert.equal(((await f.registry.get('skills_list').execute({}, context)).output as { name: string }[])[0]!.name, 'added')
  } finally { await f.close() }
})

test('missing required file formats cannot pass with an existing unrelated artifact', async () => {
  const f = await fixture()
  try {
    const agent = new Agent({ store: f.store, registry: f.registry, emit: e => f.events.push(e), provider: scripted([
      (messages: Message[]) => {
        const runtime = JSON.parse(messages.at(-1)!.content)
        return { type: 'goal', goal: { description: 'Produce video', constraints: [], criteria: [{ id: 'video', description: 'MP4 required' }],
          sources: [{ ref: `task:${runtime.taskId}`, quote: 'Produce video' }], fileRequirements: [{ extension: 'mp4', minCount: 1 }] } }
      },
      { type: 'tool', name: 'write_file', args: { path: 'unrelated.txt', text: 'not a video' } },
      { type: 'answer', text: 'Done', artifacts: ['unrelated.txt'] },
      { type: 'ask', text: 'Need to finish the video' }
    ]) })
    await agent.run(f.session, 'Produce video', new AbortController().signal)
    assert.ok(f.events.some(e => e.type === 'delivery.rejected' && String(e.data.reason).includes('.mp4')))
  } finally { await f.close() }
})

test('failed semantic review returns the original task to correction and preserves good files', async () => {
  const f = await fixture()
  try {
    let reviewCount = 0
    await new Agent({ store: f.store, registry: f.registry, emit: e => f.events.push(e), provider: scripted([
      { type: 'tool', name: 'write_file', args: { path: 'value.txt', text: 'wrong' } },
      { type: 'answer', text: 'Done', artifacts: ['value.txt'] },
      { type: 'tool', name: 'edit_file', args: { path: 'value.txt', oldText: 'wrong', newText: 'right' } },
      { type: 'answer', text: 'Corrected', artifacts: ['value.txt'] }
    ], request => {
      const observation = request.evidence.at(-1), passed = ++reviewCount > 1
      return { passed, feedback: passed ? 'Correct value' : 'Content defect: value must be right; preserve the file and correct just that value', criteria: request.goal.criteria.map((c: any) => ({ id: c.id, passed, evidence: [{ ref: observation.ref, quote: JSON.stringify(observation.body.output).slice(0, 20) }] })) }
    }) }).run(f.session, 'Write the right value', new AbortController().signal)
    assert.equal(await readFile(path.join(f.root, 'value.txt'), 'utf8'), 'right')
    assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM tasks').get()!.n, 1)
    assert.equal(reviewCount, 2)
    assert.ok(f.events.some(e => e.type === 'delivery.rejected'))
  } finally { await f.close() }
})

test('persistent directives support source-bound replace/revoke without rewriting history', async () => {
  const f = await fixture()
  try {
    const task = f.store.task(f.session, 'Remember my instruction'), ledger = new Ledger(f.store)
    ledger.initialize(task.id, task.prompt)
    const provider: Provider = { async complete(_m, _s, delta) { const text = JSON.stringify({ allowed: true, reason: 'Matches latest instruction' }); delta(text); return { text, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } } } }
    const common = { ledger, provider, session: f.session, task: task.id, catalog: [], maxBytes: 100000, signal: new AbortController().signal, emit: () => {} }
    f.store.message(f.session, task.id, { role: 'user', content: 'Always use Chinese' })
    const first = await applyDirective({ ...common, binding: ledger.snapshot(task.id, {}, []), action: { type: 'directive', operation: 'add', text: 'Use Chinese', source: { ref: 'message:1', quote: 'Always use Chinese' } } })
    f.store.message(f.session, task.id, { role: 'user', content: 'Replace that with English' })
    const second = await applyDirective({ ...common, binding: ledger.snapshot(task.id, {}, []), action: { type: 'directive', operation: 'replace', targetId: first, text: 'Use English', source: { ref: 'message:2', quote: 'Replace that with English' } } })
    assert.equal(activeDirectives(ledger, f.session)[0]!.text, 'Use English')
    f.store.message(f.session, task.id, { role: 'user', content: 'Revoke the language rule' })
    await applyDirective({ ...common, binding: ledger.snapshot(task.id, {}, []), action: { type: 'directive', operation: 'revoke', targetId: second, source: { ref: 'message:3', quote: 'Revoke the language rule' } } })
    assert.equal(activeDirectives(ledger, f.session).length, 0)
    assert.equal(ledger.records(task.id, 'directive').length, 3)
    await assert.rejects(applyDirective({ ...common, binding: ledger.snapshot(task.id, {}, []), action: { type: 'directive', operation: 'add', text: 'Invented rule', source: { ref: 'message:1', quote: 'Always use Chinese' } } }), /latest actual user/)
  } finally { await f.close() }
})

test('ineffective optional summaries do not fail the task or erase original records', async () => {
  const f = await fixture()
  try {
    const task = f.store.task(f.session, 'Keep working'), ledger = new Ledger(f.store); ledger.initialize(task.id, task.prompt)
    for (let i = 0; i < 24; i++) f.store.message(f.session, task.id, { role: 'system', content: JSON.stringify({ type: 'observation', ok: true, output: 'x'.repeat(2000) }) })
    const provider: Provider = { async complete(_m, _s, delta) {
      const text = JSON.stringify({ completed: ['badly oversized summary '.repeat(4000)], remaining: [], corrections: [], references: [], userFacts: [] })
      delta(text); return { text, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
    } }
    const messages = await historyContext({ store: f.store, ledger, provider, task: task.id, session: f.session, signal: new AbortController().signal,
      maxBytes: 65000, system: { role: 'system', content: 'system' }, runtime: { padding: 'x'.repeat(10000) }, emit: () => {} })
    assert.ok(messages.length > 1)
    assert.equal(f.store.messageRows(f.session).length, 24)
    assert.ok(ledger.records(task.id, 'summary_rejected').length)
  } finally { await f.close() }
})

test('evidence pointers quote decoded original strings and reject nonexistent/forged paths', () => {
  const body = JSON.stringify({ output: { stdout: 'Result: {"width":1280}\n中文', 'a/b': ['original'] } })
  assert.equal(matchesEvidence(body, { ref: 'record:x', path: '/output/stdout', quote: '{"width":1280}\n中文' }), true)
  assert.equal(matchesEvidence(body, { ref: 'record:x', path: '/output/a~1b/0', quote: 'original' }), true)
  assert.equal(matchesEvidence(body, { ref: 'record:x', path: '/output/absent', quote: 'original' }), false)
  assert.equal(matchesEvidence(body, { ref: 'record:x', path: '/output/stdout', quote: 'width":720' }), false)
})

test('user stop during independent review wins over a late successful verdict', async () => {
  const f = await fixture(), controller = new AbortController()
  try {
    await new Agent({ store: f.store, registry: f.registry, emit: e => f.events.push(e), provider: scripted([
      { type: 'tool', name: 'write_file', args: { path: 'kept.txt', text: 'preserve this progress' } },
      { type: 'answer', text: 'Late completion', artifacts: ['kept.txt'] }
    ], request => {
      controller.abort()
      const observed = request.evidence.at(-1)
      return { passed: true, feedback: 'Late verdict', criteria: request.goal.criteria.map((c: any) => ({ id: c.id, passed: true, evidence: [{ ref: observed.ref, quote: JSON.stringify(observed.body.output).slice(0, 20) }] })) }
    }) }).run(f.session, 'Create a file', controller.signal)
    assert.equal(f.store.latestTask(f.session)?.status, 'stopped')
    assert.ok(!f.events.some(e => e.type === 'task.completed'))
    assert.equal(await readFile(path.join(f.root, 'kept.txt'), 'utf8'), 'preserve this progress')
  } finally { await f.close() }
})

test('recovery criterion may cite a known failure and multiple distinct facts from one successful observation', async () => {
  const f = await fixture()
  try {
    f.registry.add(defineTool('known_failure', 'Return an actual known failure fixture', z.object({}), async () => ({ ok: false, output: { error: 'expected-failure' } })))
    await new Agent({ store: f.store, registry: f.registry, provider: scripted([
      { type: 'tool', name: 'known_failure', args: {} },
      { type: 'tool', name: 'write_file', args: { path: 'corrected.txt', text: 'corrected' } },
      { type: 'answer', text: 'Recovered', artifacts: ['corrected.txt'] }
    ], request => {
      const failed = request.evidence.find((e: any) => e.body.name === 'known_failure'), succeeded = request.evidence.find((e: any) => e.body.name === 'write_file')
      return { passed: true, feedback: 'Failure followed by actual correction', criteria: request.goal.criteria.map((c: any) => ({ id: c.id, passed: true, evidence: [
        { ref: failed.ref, path: '/output/error', quote: 'expected-failure' },
        { ref: succeeded.ref, path: '/output/path', quote: 'corrected.txt' },
        { ref: succeeded.ref, path: '/output/sha256', quote: succeeded.body.output.sha256 }
      ] })) }
    }) }).run(f.session, 'Demonstrate failure then correct it', new AbortController().signal)
    assert.equal(f.store.latestTask(f.session)?.status, 'completed')
  } finally { await f.close() }
})

test('initial goal and first tool are paired without an extra decision round', async () => {
  const f = await fixture()
  try {
    const agent = new Agent({ store: f.store, registry: f.registry, provider: scripted([
      (messages: Message[]) => {
        const state = JSON.parse(messages.at(-1)!.content)
        return { type: 'tool', name: 'write_file', args: { path: 'first.txt', text: 'actual' }, initialGoal: {
          description: 'Create a text file', constraints: [], criteria: [{ id: 'file', description: 'A real text file' }],
          sources: [{ ref: `task:${state.taskId}`, quote: 'Create a text file' }], fileRequirements: [{ extension: 'txt', minCount: 1 }]
        } }
      }, { type: 'answer', text: 'Done', artifacts: ['first.txt'] }
    ]) })
    await agent.run(f.session, 'Create a text file', new AbortController().signal)
    const task = f.store.latestTask(f.session)!
    assert.equal(agent.ledger.state(task.id).goal_revision, 2)
    assert.equal(agent.ledger.records(task.id, 'prepared_candidate').length, 1)
    assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM calls WHERE kind='model' AND name='decision'").get()!.n, 2)
  } finally { await f.close() }
})

test('verification repairs an exact quote pointer in its own context without rerunning tools', async () => {
  const f = await fixture()
  try {
    let reviews = 0
    const agent = new Agent({ store: f.store, registry: f.registry, provider: scripted([
      { type: 'tool', name: 'write_file', args: { path: 'pointer.txt', text: 'kept' } },
      { type: 'answer', text: 'Done', artifacts: ['pointer.txt'] }
    ], request => {
      const observed = request.evidence.at(-1), item = ++reviews === 1
        ? { ref: observed.ref, quote: '"bytes":999999' }
        : { ref: observed.ref, path: '/output/bytes', quote: '4' }
      return { passed: true, feedback: 'Actual file', criteria: request.goal.criteria.map((c: any) => ({ id: c.id, passed: true, evidence: [item] })) }
    }) })
    await agent.run(f.session, 'Create pointer.txt', new AbortController().signal)
    assert.equal(reviews, 2)
    assert.equal(agent.ledger.records(f.store.latestTask(f.session)!.id, 'verification_repair').length, 1)
    assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM calls WHERE kind='tool'").get()!.n, 1)
  } finally { await f.close() }
})

test('local write inspector checks the exact original target without repeating a write', async () => {
  const f = await fixture()
  try {
    const file = path.join(f.root, 'original.txt'); await writeFile(file, 'original bytes')
    const tool = f.registry.get('write_file'), context = { cwd: f.root, logDirectory: f.root, signal: new AbortController().signal }
    const result = await tool.inspect!({ path: 'original.txt', text: 'different requested bytes' }, context)
    assert.equal(result.executionEnded, true)
    assert.equal((result.output as { matchesOriginalWrite: boolean }).matchesOriginalWrite, false)
    assert.equal(await readFile(file, 'utf8'), 'original bytes')
  } finally { await f.close() }
})

test('an execution task cannot bypass actual work by returning an empty artifact list', async () => {
  const f = await fixture()
  try {
    const decisions = scripted([
      { type: 'answer', text: 'I created the file', artifacts: [] },
      { type: 'tool', name: 'write_file', args: { path: 'required.txt', text: 'real result' } },
      { type: 'answer', text: 'Actually created', artifacts: ['required.txt'] }
    ])
    const provider: Provider = { async complete(messages, signal, delta, options) {
      if (messages[0]?.content.includes('PURPOSE: answer_admission')) {
        const text = JSON.stringify({ answerOnly: false, explanation: 'User requested an actual file; a bare claim is not execution' }); delta(text)
        return { text, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
      }
      return decisions.complete(messages, signal, delta, options)
    } }
    await new Agent({ store: f.store, registry: f.registry, provider, emit: e => f.events.push(e) }).run(f.session, 'Create required.txt', new AbortController().signal)
    assert.ok(f.events.some(e => e.type === 'delivery.rejected' && String(e.data.reason).includes('Actual execution')))
    assert.equal(f.events.filter(e => e.type === 'task.completed').length, 1)
    assert.equal(await readFile(path.join(f.root, 'required.txt'), 'utf8'), 'real result')
  } finally { await f.close() }
})
