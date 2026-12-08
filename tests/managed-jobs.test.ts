import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { Store } from '../src/storage.ts'
import { Ledger } from '../src/core/ledger.ts'
import { Registry } from '../src/tools/registry.ts'
import { registerJobs } from '../src/tools/jobs.ts'

test('background jobs use the same LPAC execution adapter, publish once and retain original inspect/stop receipts', { skip: process.platform !== 'win32' }, async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'runweft-managed-job-')), state = await mkdtemp(path.join(os.tmpdir(), 'runweft-job-state-'))
  const store = new Store(state), ledger = new Ledger(store), registry = new Registry()
  registry.managedHome = path.resolve('.local/full-20261208')
  registerJobs(registry, store, ledger)
  const session = store.createSession(cwd), task = store.task(session, 'Managed background proof'); ledger.initialize(task.id, task.prompt)
  const context = { cwd, taskId: task.id, sessionId: session, logDirectory: state, signal: new AbortController().signal, callId: 'original-start' }
  try {
    const first = await registry.get('exec_start').execute({ program: 'node', args: ['-e', 'require("fs").writeFileSync("job-proof.txt","once");console.log("original job");'], cwd }, context)
    const jobId = (first.output as any).jobId
    let result
    for (let i = 0; i < 6; i++) {
      result = await registry.get('exec_poll').execute({ jobId, waitMs: 30000 }, context)
      if (!['starting', 'running'].includes((result.output as any).status)) break
    }
    assert.equal(result!.ok, true, JSON.stringify(result)); assert.equal((result!.output as any).lpac, true)
    assert.equal(await readFile(path.join(cwd, 'job-proof.txt'), 'utf8'), 'once')
    assert.equal(ledger.records(task.id, 'job').length, 1)
    const inspected = await registry.get('exec_start').inspect!({}, context)
    assert.equal(inspected.executionEnded, true)
  } finally { store.close(); await rm(cwd, { recursive: true, force: true }); await rm(state, { recursive: true, force: true }) }
})
