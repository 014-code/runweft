import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { ServiceState } from '../src/server/state.ts'
import { readNotifications, taskNotifications } from '../src/server/presentation.ts'

test('notification read state persists, bulk read is bounded, and feed cursor does not redeliver existing events', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rw-inbox-'))
  let state = new ServiceState(root)
  const session = randomUUID()
  state.store.db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(session, root, new Date().toISOString())
  const task = state.store.task(session, 'Notification acceptance')
  const event = (type: string) => state.store.event({ type, sessionId: session, taskId: task.id, time: new Date().toISOString(), data: { text: type } })
  event('task.completed'); event('task.waiting'); event('reminder.due'); event('delivery.pending')
  const feed = taskNotifications(state), first = feed.items[0]!.id
  assert.equal(feed.items.length, 4); assert.ok(feed.items.every(item => !item.read))
  assert.equal(feed.items.at(-1)!.title, '交付等待确认')
  readNotifications(state, { id: first }); readNotifications(state, { id: first })
  state.close(); state = new ServiceState(root)
  assert.equal(taskNotifications(state).items[0]!.read, true)
  readNotifications(state, { through: feed.cursor })
  event('task.failed')
  assert.equal(taskNotifications(state).items.filter(item => !item.read).length, 1)
  const newer = taskNotifications(state, feed.cursor)
  assert.equal(newer.items.length, 1); assert.equal(newer.items[0]!.status, 'failed')
  assert.equal(taskNotifications(state, newer.cursor).items.length, 0)
  event('model.started')
  const wrong = state.db.prepare('SELECT MAX(id) AS id FROM events').get()!.id as number
  assert.throws(() => readNotifications(state, { id: wrong }), /not found/)
  state.close()
})
