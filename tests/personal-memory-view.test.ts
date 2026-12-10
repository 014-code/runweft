import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import path from 'node:path'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { ConfigSchema } from '../src/config.ts'
import { ServiceState } from '../src/server/state.ts'
import { memoryView } from '../src/server/memory-view.ts'

test('memory browser uses original SDK owner/project scopes and returns source evidence without model calls',
  { skip: process.platform !== 'linux' || !process.env.RUNWEFT_MEMORY_PYTHON }, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'rw-memory-view-')), state = new ServiceState(root), config = ConfigSchema.parse({ memory: true })
    const session = randomUUID(); state.db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(session, root, new Date().toISOString())
    try {
      assert.deepEqual((await memoryView(state, config)).results, [])
      const { installationId } = JSON.parse(await readFile(path.join(root, 'memory-sdk/owner.json'), 'utf8'))
      const db = new DatabaseSync(path.join(root, 'memory-sdk/data/memory_state.db'))
      const project = 'project:' + createHash('sha256').update(path.resolve(root)).digest('hex')
      const add = (id: string, owner: string, scope: string, lifecycle: string) => db.prepare(`INSERT INTO facts(id,owner,scope,text,state,evidence,assessment) VALUES(?,?,?,?,?,?,?)`)
        .run(id, owner, scope, '请默认使用中文回答', lifecycle, '["message:42"]', JSON.stringify({ support: [{ record_id: 'message:42', quote: '请记住我默认使用中文' }] }))
      add('own', installationId, project, 'active'); add('forgotten', installationId, 'personal', 'forgotten')
      add('foreign', 'other-owner', project, 'active'); add('other-project', installationId, 'project:other', 'active'); db.close()
      const view = await memoryView(state, config)
      assert.equal(view.total, 1); assert.equal(view.results[0].id, 'own'); assert.equal(view.results[0].assessment.support[0].quote, '请记住我默认使用中文')
      assert.equal((await memoryView(state, config, undefined, 'all')).total, 2)
      assert.equal((await memoryView(state, config, 'own')).id, 'own')
      await assert.rejects(memoryView(state, config, 'foreign'), /NOT_FOUND/)
      assert.equal(state.db.prepare('SELECT COUNT(*) AS n FROM calls').get()!.n, 0)
      assert.equal(state.db.prepare('SELECT COUNT(*) AS n FROM tasks').get()!.n, 0)
    } finally { state.close() }
  })
