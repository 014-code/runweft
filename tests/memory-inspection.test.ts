import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { packageRoot, runHost } from '../src/execution/assets.ts'

test('memory inspection distinguishes pre-commit, planned, absent and live-writer events without model calls',
  { skip: process.platform !== 'linux' || !process.env.RUNWEFT_MEMORY_PYTHON }, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'runweft-memory-inspection-'))
    const python = process.env.RUNWEFT_MEMORY_PYTHON!, data = path.join(root, 'data')
    await mkdir(data)
    const config = JSON.parse(await readFile(path.join(packageRoot, 'vendor/memory/defaults.json'), 'utf8'))
    config.storage.data_dir = data
    for (const task of Object.values(config.tasks) as Record<string, string>[]) {
      for (const key of Object.keys(task)) task[key] = path.join(packageRoot, 'vendor/memory/prompts', task[key]!)
    }
    const file = path.join(root, 'config.json'); await writeFile(file, JSON.stringify(config))
    const identity = { user_id: 'inspection-owner', session_id: 'inspection-session', turn_id: 'inspection-turn' }
    // Python's canonical digest uses the same compact sorted JSON; arrays have no keys.
    const key = createHash('sha256').update(JSON.stringify(Object.values(identity))).digest('hex')
    const database = new DatabaseSync(path.join(data, 'memory_state.db'))
    database.exec('CREATE TABLE events(event_key TEXT PRIMARY KEY,phase TEXT,response TEXT)')
    database.prepare('INSERT INTO events VALUES(?,?,NULL)').run(key, 'received')
    const inspect = async () => {
      const result = await runHost(python, ['-I', '-B', path.join(packageRoot, 'vendor/memory/entry.py'), file], {
        input: JSON.stringify({ schema_version: 2, op: 'inspect', identity }), signal: AbortSignal.timeout(60000),
        env: { ...process.env, RUNWEFT_MEMORY_PROXY_URL: 'http://127.0.0.1:1/v1', RUNWEFT_MEMORY_PROXY_TOKEN: 'unused-inspection-token',
          RUNWEFT_EMBEDDING_ID: 'inspection-only', RUNWEFT_EMBEDDING_DIMENSIONS: '8', RUNWEFT_EMBEDDING_SPACE: 'inspection-only' } })
      assert.equal(result.code, 0, result.stderr)
      return JSON.parse(result.stdout).data
    }
    try {
      for (const phase of ['received', 'extracted']) {
        database.prepare('UPDATE events SET phase=?').run(phase)
        const actual = await inspect()
        assert.equal(actual.phase, phase); assert.equal(actual.formal_effects, 'not_committed')
        assert.equal(actual.execution_ended, true); assert.equal(actual.settled, false)
      }
      database.prepare("UPDATE events SET phase='planned'").run()
      const planned = await inspect()
      assert.equal(planned.formal_effects, 'unknown'); assert.equal(planned.execution_ended, true)
      const lock = spawn(python, ['-I', '-u', '-c',
        'import portalocker,sys; f=portalocker.Lock(sys.argv[1],timeout=0); f.acquire(); print("locked",flush=True); sys.stdin.read(); f.release()', path.join(data, 'component.lock')],
      { stdio: ['pipe', 'pipe', 'pipe'] })
      try {
        await once(lock.stdout!, 'data')
        const busy = await inspect()
        assert.equal(busy.phase, 'busy'); assert.equal(busy.execution_ended, false)
        assert.equal(busy.formal_effects, 'unknown')
      } finally { const ended = once(lock, 'exit'); lock.stdin!.end(); await ended }
      database.prepare('DELETE FROM events').run()
      const absent = await inspect()
      assert.equal(absent.phase, 'not_found'); assert.equal(absent.execution_ended, false)
      assert.equal(absent.formal_effects, 'unknown')
    } finally { database.close() }
  })
