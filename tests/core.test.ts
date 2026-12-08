import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Agent } from '../src/core/agent.ts'
import { Store } from '../src/storage.ts'
import { Registry } from '../src/tools/registry.ts'
import { registerFileTools } from '../src/tools/files.ts'
import { execTool } from '../src/tools/process.ts'
import { registerSkills } from '../src/tools/skills.ts'
import type { Provider, Message, Event } from '../src/contracts.ts'
import { projectContext } from '../src/context.ts'
import { execFileSync } from 'node:child_process'

function scripted(actions: unknown[], inspect?: (messages: Message[]) => void): Provider {
  let cursor = 0
  return { async complete(messages, _signal, delta) {
    if (messages[0]?.content.includes('PURPOSE: answer_admission')) {
      const text = JSON.stringify({ answerOnly: true, explanation: 'Fixture plain answer' }); delta(text)
      return { text, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' }
    }
    if (messages[0]?.content.includes('PURPOSE: verification')) {
      const request = JSON.parse(messages[1]!.content)
      const evidence = request.evidence.findLast((item: { body: { ok: boolean; unknown?: boolean } }) => item.body.ok && !item.body.unknown)
      const text = JSON.stringify({ passed: true, feedback: 'Fixture review', criteria: request.goal.criteria.map((c: { id: string }) => ({ id: c.id, passed: true, evidence: [{ ref: evidence.ref, quote: JSON.stringify(evidence.body.output).slice(0, 30) }] })) })
      delta(text); return { text, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' }
    }
    inspect?.(messages)
    if (cursor >= actions.length) throw new Error('Unexpected extra model call')
    const text = typeof actions[cursor] === 'string' ? actions[cursor++] as string : JSON.stringify(actions[cursor++])
    delta(text)
    return { text, usage: { inputTokens: 10, outputTokens: 20 }, finishReason: 'stop' }
  } }
}
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'runweft-test-')), store = new Store(path.join(root, 'state'))
  const registry = new Registry(); registerFileTools(registry); registry.add(execTool)
  const session = store.createSession(root)
  return { root, store, registry, session, async close() { store.close(); await rm(root, { recursive: true, force: true }) } }
}

test('real subprocess failure is observed, corrected, and a real artifact is hashed', async () => {
  const f = await fixture(), events: Event[] = []
  try {
    const provider = scripted([
      { type: 'tool', name: 'exec', args: { program: process.execPath, args: ['-e', 'console.error("deliberate failure");process.exit(3)'] } },
      { type: 'tool', name: 'write_file', args: { path: 'report.txt', text: 'corrected result' } },
      { type: 'answer', text: 'Done', artifacts: ['report.txt'] }
    ])
    await new Agent({ store: f.store, registry: f.registry, provider, emit: e => events.push(e) }).run(f.session, 'Create report', new AbortController().signal)
    assert.equal(await readFile(path.join(f.root, 'report.txt'), 'utf8'), 'corrected result')
    assert.equal(events.find(e => e.type === 'tool.finished')?.data.ok, false)
    const final = events.find(e => e.type === 'task.completed')!
    assert.match((final.data.artifacts as { sha256: string }[])[0]!.sha256, /^[a-f0-9]{64}$/)
    assert.equal(f.store.latestTask(f.session)?.status, 'completed')
    await assert.rejects(new Agent({ store: f.store, registry: f.registry, provider: scripted([]) }).run(f.session, undefined, new AbortController().signal, true), /No interrupted/)
    assert.equal(f.store.latestTask(f.session)?.status, 'completed')
  } finally { await f.close() }
})

test('unregistered/invalid tool candidates never execute; missing delivery is rejected', async () => {
  const f = await fixture(), events: Event[] = []
  try {
    await new Agent({ store: f.store, registry: f.registry, emit: e => events.push(e), provider: scripted([
      { type: 'tool', name: 'imaginary', args: {} },
      { type: 'tool', name: 'write_file', args: { path: 'bad.txt' } },
      { type: 'answer', text: 'Not really done', artifacts: ['absent.mp4'] },
      { type: 'answer', text: 'No file was created', artifacts: [] }
    ]) }).run(f.session, 'Test', new AbortController().signal)
    assert.equal(events.filter(e => e.type === 'decision.rejected').length, 2)
    assert.equal(events.filter(e => e.type === 'tool.started').length, 0)
    assert.equal(events.filter(e => e.type === 'delivery.rejected').length, 1)
  } finally { await f.close() }
})

test('session writer exclusion and crash recovery preserve unknown intent without replay', async () => {
  const f = await fixture()
  try {
    const release = f.store.acquire(f.session)
    assert.throws(() => f.store.acquire(f.session), /already active/)
    release()
    const task = f.store.task(f.session, 'Interrupted write')
    f.store.beginCall(task.id, 'tool', 'exec', { program: 'not-replayed' })
    f.store.recover(f.session)
    assert.equal(f.store.unknown(f.session).length, 1)
    assert.equal(f.store.latestTask(f.session)?.status, 'interrupted')
    const agent = new Agent({ store: f.store, registry: f.registry, provider: scripted([]) })
    await assert.rejects(agent.run(f.session, undefined, new AbortController().signal, true), /unknown effects/)
    assert.equal(f.store.latestTask(f.session)?.status, 'interrupted')
    assert.equal(f.store.unknown(f.session).length, 1)
    let observed = false
    await new Agent({ store: f.store, registry: f.registry, provider: scripted([{ type: 'answer', text: 'Independent answer', artifacts: [] }], messages => {
      observed = messages.some(message => message.content.includes('unresolved'))
    }) }).run(f.session, 'An unrelated question', new AbortController().signal, false, { newTask: true })
    assert.equal(observed, true)
    assert.equal(f.store.unknown(f.session).length, 1)
  } finally { await f.close() }
})

test('stop aborts a real running process and conservatively retains its effects', async () => {
  const f = await fixture(), controller = new AbortController()
  try {
    const agent = new Agent({ store: f.store, registry: f.registry, provider: scripted([
      { type: 'tool', name: 'exec', args: { program: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'] } }
    ]), emit(event) { if (event.type === 'tool.started') setTimeout(() => controller.abort(), 150) } })
    await agent.run(f.session, 'Run then stop', controller.signal)
    assert.equal(f.store.latestTask(f.session)?.status, 'stopped')
    assert.equal(f.store.unknown(f.session).length, 1)
  } finally { await f.close() }
})

test('history sending copy elides old known logs, preserves user requirements and unknown operations', () => {
  const original: Message[] = [
    { role: 'system', content: 'system' }, { role: 'user', content: 'keep all requirements' },
    { role: 'system', content: JSON.stringify({ type: 'observation', output: 'x'.repeat(20000), unknown: false }) },
    { role: 'system', content: JSON.stringify({ type: 'observation', output: 'unresolved', unknown: true }) },
    { role: 'assistant', content: 'latest' }, { role: 'user', content: 'current request' }
  ]
  const projected = projectContext(original, 8000)
  assert.ok(projected[2]!.content.includes('compacted'))
  assert.equal(original[2]!.content.includes('compacted'), false)
  assert.equal(projected[1]!.content, original[1]!.content)
  assert.equal(projected[3]!.content, original[3]!.content)
  assert.throws(() => projectContext([{ role: 'user', content: 'x'.repeat(10000) }], 100), /Required context/)
})

test('Skill discovery and supporting reads work, traversal is rejected', async () => {
  const f = await fixture()
  try {
    const directory = path.join(f.root, 'skills', 'sample')
    await mkdir(directory, { recursive: true })
    await writeFile(path.join(directory, 'SKILL.md'), '---\nname: sample\ndescription: Test file creation\n---\nUse write_file.')
    await writeFile(path.join(directory, 'reference.txt'), 'real reference')
    await registerSkills(f.registry, [path.join(f.root, 'skills')])
    const context = { cwd: f.root, logDirectory: f.root, signal: new AbortController().signal }
    const result = await f.registry.get('skill_read').execute({ name: 'sample', file: 'reference.txt' }, context)
    assert.equal((result.output as { text: string }).text, 'real reference')
    await assert.rejects(f.registry.get('skill_read').execute({ name: 'sample', file: '../../state/sessions.sqlite3' }, context), /escapes/)
  } finally { await f.close() }
})

test('truncated output continues the same candidate and dispatches exactly once', async () => {
  const f = await fixture()
  try {
    let count = 0
    const provider: Provider = { async complete(messages, _signal, delta, options) {
      if (messages[0]?.content.includes('PURPOSE: answer_admission')) {
        const text = JSON.stringify({ answerOnly: true, explanation: 'A hello response' }); delta(text)
        return { text, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' }
      }
      const text = count++ === 0 ? '{"type":"answer","text":"hel' : 'lo","artifacts":[]}'
      if (count === 2) { assert.equal(options?.continuation, true); assert.ok(messages.at(-1)!.content.includes('suffix')) }
      delta(text)
      return { text, usage: { inputTokens: null, outputTokens: null }, finishReason: count === 1 ? 'length' : 'stop' }
    } }
    await new Agent({ store: f.store, registry: f.registry, provider }).run(f.session, 'Say hello', new AbortController().signal)
    assert.equal(count, 2)
    assert.ok(f.store.messages(f.session).at(-1)!.content.includes('hello'))
  } finally { await f.close() }
})

test('a fresh process recovers a dead writer lock and never replays persisted intent', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'runweft-exit-test-'))
  let store: Store | undefined
  try {
    const session = execFileSync(process.execPath, ['tests/fixtures/interrupted-writer.mjs', path.join(root, 'state'), root], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    store = new Store(path.join(root, 'state'))
    const release = store.acquire(session)
    try { store.recover(session) } finally { release() }
    assert.equal(store.latestTask(session)?.status, 'interrupted')
    assert.equal(store.unknown(session).length, 1)
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM calls').get()!.n, 1)
  } finally { store?.close(); await rm(root, { recursive: true, force: true }) }
})
