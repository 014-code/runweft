import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/storage.ts'
import { Ledger } from '../src/core/ledger.ts'
import { Registry } from '../src/tools/registry.ts'
import { registerJobs } from '../src/tools/jobs.ts'

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'runweft-job-')), store = new Store(path.join(root, 'state'))
  const session = store.createSession(root), task = store.task(session, 'Job test'), ledger = new Ledger(store), registry = new Registry()
  ledger.initialize(task.id, task.prompt)
  const jobs = registerJobs(registry, store, ledger), context = { cwd: root, logDirectory: root, taskId: task.id, sessionId: session, callId: 'original', signal: new AbortController().signal }
  return { store, ledger, registry, jobs, context, root, async close() {
    await jobs.stopOwned(task.id)
    store.close(); await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 })
  } }
}
test('background program is launched once, polled by original ID and inspected without replay', async () => {
  const f = await fixture()
  try {
    const start = f.registry.get('exec_start')
    const args = start.validate({ program: process.execPath, args: ['-e', 'setTimeout(()=>console.log("original-result"),400)'] })
    const started = await start.execute(args, f.context), jobId = (started.output as { jobId: string }).jobId
    const poll = f.registry.get('exec_poll'), result = await poll.execute(poll.validate({ jobId, waitMs: 5000 }), f.context)
    assert.equal((result.output as { status: string }).status, 'succeeded')
    assert.ok((result.output as { stdout: string }).stdout.includes('original-result'))
    const inspected = await start.inspect!(args, f.context)
    assert.equal(inspected.executionEnded, true)
    assert.equal(f.ledger.records(f.context.taskId, 'job').length, 1)
    await f.jobs.assertFinished(f.context.taskId)
    await assert.rejects(poll.execute(poll.validate({ jobId, waitMs: 0 }), { ...f.context, sessionId: f.store.createSession(f.root) }), /does not belong/)
  } finally { await f.close() }
})
test('active job prevents completion and explicit stop terminates the original process', async () => {
  const f = await fixture()
  try {
    const start = f.registry.get('exec_start'), args = start.validate({ program: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'] })
    const originalCall = f.store.beginCall(f.context.taskId, 'tool', 'exec_start', args); f.context.callId = originalCall
    const result = await start.execute(args, f.context)
    f.store.endCall(originalCall, 'succeeded', result)
    const jobId = (result.output as { jobId: string }).jobId
    await assert.rejects(f.jobs.assertFinished(f.context.taskId), /still active/)
    assert.equal((await start.execute(args, f.context)).ok, false)
    assert.equal(f.ledger.records(f.context.taskId, 'job').length, 1)
    const stop = f.registry.get('exec_stop'); await stop.execute(stop.validate({ jobId }), f.context)
    const poll = f.registry.get('exec_poll'), ended = await poll.execute(poll.validate({ jobId, waitMs: 5000 }), f.context)
    assert.equal((ended.output as { status: string }).status, 'cancelled')
    assert.equal(ended.executionEnded, true)
    await f.jobs.refreshSession(f.context.sessionId)
    assert.equal(f.store.unknown(f.context.sessionId)[0]!.id, originalCall)
    assert.equal(f.store.db.prepare('SELECT status FROM calls WHERE id=?').get(originalCall)!.status, 'succeeded')
  } finally { await f.close() }
})
