import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { Store } from '../src/storage.ts'

test('session CLI rename/export/import/delete works without API credentials or executing old work', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'runweft-cli03-')), original = path.join(root, 'original'), imported = path.join(root, 'imported')
  try {
    const store = new Store(original), id = store.createSession(root), task = store.task(id, 'Pending task, never execute automatically')
    store.message(id, task.id, { role: 'user', content: 'Original source' }); store.setStatus(task.id, 'stopped'); store.close()
    const env = { ...process.env }; delete env.RUNWEFT_API_KEY; delete env.OPENAI_API_KEY
    const run = async (home: string, args: string[]) => {
      const result = await promisify(execFile)(process.execPath, ['--experimental-strip-types', 'src/cli/main.ts', ...args], {
        env: { ...env, RUNWEFT_HOME: home }, windowsHide: true
      })
      return JSON.parse(result.stdout)
    }
    await run(original, ['sessions', 'rename', id, '中文恢复任务'])
    assert.equal((await run(original, ['sessions']))[0].name, '中文恢复任务')
    const file = path.join(root, 'archive.json')
    await run(original, ['sessions', 'export', id, file])
    assert.equal((await run(imported, ['sessions', 'import', file])).imported, id)
    const verify = new Store(imported)
    assert.equal(verify.latestTask(id)!.status, 'stopped')
    assert.equal(verify.db.prepare('SELECT count(*) AS n FROM calls').get()!.n, 0); verify.close()
    assert.equal((await run(imported, ['sessions', 'delete', id])).userFilesDeleted, false)
    assert.deepEqual(await run(imported, ['sessions']), [])
    assert.deepEqual(await run(imported, ['memories', 'list']), [])
    assert.equal((await run(imported, ['permissions', 'show'])).mode, 'unrestricted')
  } finally { await rm(root, { recursive: true, force: true }) }
})
