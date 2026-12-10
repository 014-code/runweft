import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { PersonalService } from '../src/server/service.ts'
import { personalHttp } from '../src/server/http.ts'
import { cloudAgent } from '../src/server/host.ts'
import { fireReminders, listReminders, updateReminder } from '../src/server/reminders.ts'
import { taskNotifications } from '../src/server/presentation.ts'
import { ConfigSchema } from '../src/config.ts'

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'runweft-reminder-')), config = ConfigSchema.parse({ memory: false, apiKey: 'fixture-key' })
  const service = new PersonalService({ root, config, image: 'unused' }), session = randomUUID()
  await service.session(session, 'Reminders')
  const agent = cloudAgent(service.state, config, session, 'unused', () => {})
  const task = service.state.store.task(session, 'Remind me')
  const args = { text: '交材料', at: new Date(Date.now() + 60_000).toISOString() }
  const call = service.state.store.beginCall(task.id, 'tool', 'reminder_create', args)
  const context = { cwd: service.state.store.session(session).cwd, sessionId: session, taskId: task.id, callId: call, signal: new AbortController().signal, logDirectory: '' }
  let closed = false
  return { service, session, agent, task, args, context, async close() { if (closed) return; closed = true; await agent.close(); await service.close() } }
}

test('conversation reminder survives restart and fires exactly once without a model or replacing an active task', async () => {
  const f = await fixture()
  const tool = f.agent.options.registry.get('reminder_create')
  try {
    const first = await tool.execute(f.args, f.context), again = await tool.execute(f.args, f.context)
    assert.equal((first.output as any).id, (again.output as any).id)
    assert.equal(listReminders(f.service.state).length, 1)
    assert.equal((await tool.inspect!(f.args, f.context)).executionEnded, true)
    const root = f.service.state.root
    await f.close()
    const recovered = new PersonalService({ root, config: ConfigSchema.parse({ memory: false }), image: 'unused',
      provider: { async complete() { throw new Error('Reminder must not call the model') } } })
    try {
      const newer = recovered.state.store.task(f.session, 'An unrelated active task')
      const due = listReminders(recovered.state)[0]!.due
      fireReminders(recovered.state, due + 1000); fireReminders(recovered.state, due + 2000)
      assert.equal(recovered.state.store.latestTask(f.session)!.id, newer.id)
      assert.equal(recovered.state.store.latestTask(f.session)!.status, 'running')
      const events = recovered.state.db.prepare("SELECT * FROM events WHERE type='reminder.due'").all()
      assert.equal(events.length, 1)
      assert.equal(events[0]!.task_id, f.task.id)
      assert.equal(listReminders(recovered.state)[0]!.status, 'fired')
      const feed = taskNotifications(recovered.state)
      assert.equal(feed.items[0]!.status, 'reminder')
      assert.equal(feed.items[0]!.title, '提醒到时间了')
      assert.match(String(feed.items[0]!.text), /交材料/)
      assert.equal(taskNotifications(recovered.state, Number(feed.cursor)).items.length, 0)
      assert.equal(recovered.state.store.messages(f.session).filter(m => m.role === 'assistant').length, 1)
    } finally { await recovered.close() }
  } finally { await f.close() }
})

test('cancel/done prevents firing; session and past-time validation preserve real boundaries', async () => {
  const f = await fixture()
  try {
    const tool = f.agent.options.registry.get('reminder_create')
    await assert.rejects(tool.execute({ ...f.args, at: new Date(Date.now() - 1000).toISOString() }, f.context), /future/)
    await assert.rejects(tool.execute(f.args, { ...f.context, sessionId: randomUUID() }), /original session/)
    await tool.execute(f.args, f.context)
    const row = listReminders(f.service.state)[0]!
    assert.throws(() => updateReminder(f.service.state, randomUUID(), row.id, 'cancelled'), /not found/)
    updateReminder(f.service.state, f.session, row.id, 'done')
    fireReminders(f.service.state, row.due + 1)
    assert.equal(taskNotifications(f.service.state).items.length, 0)
    assert.throws(() => updateReminder(f.service.state, f.session, row.id, 'cancelled'), /already done/)
  } finally { await f.close() }
})

test('reminder API requires access credential and scopes mutations to the conversation', async () => {
  const f = await fixture(), token = 'reminder-test-credential-01234567890123456789'
  const server = personalHttp(f.service, token)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  try {
    await f.agent.options.registry.get('reminder_create').execute(f.args, f.context)
    assert.equal((await fetch(base + '/reminders')).status, 401)
    const feed = await (await fetch(base + '/reminders', { headers })).json() as any
    assert.equal(feed.timeZone, 'Asia/Shanghai'); assert.equal(feed.reminders.length, 1)
    const id = feed.reminders[0].id, other = randomUUID(); await f.service.session(other, 'Other')
    assert.equal((await fetch(`${base}/sessions/${other}/reminders/${id}`, { method: 'POST', headers, body: JSON.stringify({ status: 'cancelled' }) })).status, 400)
    assert.equal((await fetch(`${base}/sessions/${f.session}/reminders/${id}`, { method: 'POST', headers, body: JSON.stringify({ status: 'cancelled' }) })).status, 200)
    assert.equal(listReminders(f.service.state)[0]!.status, 'cancelled')
  } finally { server.close(); server.closeAllConnections(); await f.close() }
})
