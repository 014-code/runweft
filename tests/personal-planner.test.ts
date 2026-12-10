import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { PersonalService } from '../src/server/service.ts'
import { cloudAgent } from '../src/server/host.ts'
import { personalHttp } from '../src/server/http.ts'
import { ConfigSchema } from '../src/config.ts'
import { listTodos, changeTodo } from '../src/server/todos.ts'
import { listReminders, fireReminders } from '../src/server/reminders.ts'
import { calendarRequests, claimCalendar, completeCalendar, CalendarInput } from '../src/server/calendar.ts'

const config = ConfigSchema.parse({ memory: false, apiKey: 'fixture-key' })
async function fixture() {
  const service = new PersonalService({ root: await mkdtemp(path.join(os.tmpdir(), 'runweft-planner-')), config, image: 'unused' })
  const session = randomUUID(); await service.session(session, 'Planner')
  const agent = cloudAgent(service.state, config, session, 'unused', () => {})
  const task = service.state.store.task(session, 'Plan my day')
  const invoke = async (name: string, args: Record<string, unknown>) => {
    const callId = service.state.store.beginCall(task.id, 'tool', name, args), tool = agent.options.registry.get(name)
    return tool.execute(tool.validate(args), { sessionId: session, taskId: task.id, callId, cwd: service.state.store.session(session).cwd, signal: new AbortController().signal, logDirectory: '' })
  }
  return { service, session, agent, task, invoke, async close() { await agent.close(); await service.close() } }
}

test('todo accepts no dates; deadline differs from reminder, survives reopen, and can be listed/edited from another conversation', async () => {
  const f = await fixture()
  try {
    const created = await f.invoke('todo_create', { title: '准备材料' }), todo = created.output as any
    assert.equal(todo.due, null); assert.equal(todo.reminder, null)
    const dueAt = new Date(Date.now() + 10 * 86400000).toISOString(), remindAt = new Date(Date.now() + 3600000).toISOString()
    await f.invoke('todo_update', { id: todo.id, dueAt, remindAt })
    const withReminder = listTodos(f.service.state)[0]!, originalReminder = listReminders(f.service.state)[0]!
    assert.notEqual(withReminder.due, withReminder.remind_at)
    const later = new Date(Date.now() + 7200000).toISOString()
    await f.invoke('todo_update', { id: todo.id, title: '准备面试材料', remindAt: later })
    assert.equal(listReminders(f.service.state)[0]!.id, originalReminder.id)
    assert.equal(listReminders(f.service.state)[0]!.due, Date.parse(later))
    fireReminders(f.service.state, Date.parse(later) + 1)
    assert.equal(listTodos(f.service.state)[0]!.status, 'open')
    const other = randomUUID(); await f.service.session(other, 'Another conversation')
    const second = cloudAgent(f.service.state, config, other, 'unused', () => {})
    try {
      const all = await second.options.registry.get('todo_list').execute({ scope: 'all', includeClosed: false }, { cwd: '.', signal: new AbortController().signal, logDirectory: '' })
      assert.equal((all.output as any[])[0].session, f.session)
      const empty = (await f.invoke('todo_create', { title: '跨会话添加提醒' })).output as any
      const secondTask = f.service.state.store.task(other, 'Remind the existing todo')
      const at = new Date(Date.now() + 10800000).toISOString(), args = { id: empty.id, session: f.session, remindAt: at }
      const callId = f.service.state.store.beginCall(secondTask.id, 'tool', 'todo_update', args)
      const result = await second.options.registry.get('todo_update').execute(args, { cwd: '.', sessionId: other, taskId: secondTask.id, callId, signal: new AbortController().signal, logDirectory: '' })
      fireReminders(f.service.state, Date.parse(at) + 1)
      const event = f.service.state.db.prepare("SELECT * FROM events WHERE type='reminder.due' AND json_extract(data,'$.reminderId')=?").get(String((result.output as any).reminder))!
      assert.equal(event.session_id, f.session)
      assert.notEqual(event.task_id, secondTask.id)
      changeTodo(f.service.state, f.session, empty.id, '', { status: 'done' })
    } finally { await second.close() }
    changeTodo(f.service.state, f.session, todo.id, '', { status: 'done' })
    assert.equal(listTodos(f.service.state).length, 0)
    assert.equal(listReminders(f.service.state)[0]!.status, 'done')
    changeTodo(f.service.state, f.session, todo.id, '', { status: 'open' })
    assert.equal(listReminders(f.service.state)[0]!.status, 'done', 'reopening must not resurrect an old alarm')
    const count = listReminders(f.service.state).length
    await assert.rejects(f.invoke('todo_update', { id: todo.id, title: 'bad date', remindAt: new Date(0).toISOString() }), /future/)
    assert.equal(listTodos(f.service.state)[0]!.title, '准备面试材料', 'failed date update rolls back title and reminder together')
    assert.equal(listReminders(f.service.state).length, count)
  } finally { await f.close() }
})

test('phone calendar intent is pending, original device owns execution and duplicate receipts cannot requeue or change facts', async () => {
  const f = await fixture()
  try {
    const input = { operation: 'create', title: '面试', start: '2027-01-15T15:00:00+08:00', end: '2027-01-15T16:00:00+08:00' }
    await f.invoke('phone_calendar_request', input)
    await f.invoke('phone_calendar_request', input)
    const requests = calendarRequests(f.service.state, f.session)
    assert.equal(requests.length, 1); assert.equal(requests[0]!.status, 'pending'); assert.equal(requests[0]!.result, null)
    const id = requests[0]!.id, device = randomUUID()
    claimCalendar(f.service.state, f.session, id, device)
    assert.throws(() => claimCalendar(f.service.state, f.session, id, randomUUID()), /Original device/)
    completeCalendar(f.service.state, f.session, id, { device, status: 'unknown', output: { reason: 'lost native receipt' }, continue: false })
    await assert.rejects(f.invoke('phone_calendar_request', { ...input, title: '面试', end: '2027-01-15T17:00:00+08:00' }), /unknown effects/)
    const receipt = { device, status: 'succeeded' as const, output: { event: { id: 'native-17', version: 'actual-version' } }, continue: true }
    completeCalendar(f.service.state, f.session, id, receipt)
    completeCalendar(f.service.state, f.session, id, receipt)
    assert.equal(f.service.state.requests(f.session).length, 1)
    assert.equal(f.service.state.requests(f.session)[0]!.id, `calendar-${id}`)
    assert.throws(() => completeCalendar(f.service.state, f.session, id, { ...receipt, output: { different: true } }), /different result/)
    assert.equal(calendarRequests(f.service.state, f.session)[0]!.result.output.event.id, 'native-17')
    assert.equal(CalendarInput.safeParse({ operation: 'update', title: 'test', start: input.start, end: input.end }).success, false)
    assert.equal(CalendarInput.safeParse({ operation: 'list', start: input.start, end: '2028-01-15T16:00:00+08:00' }).success, false)
  } finally { await f.close() }
})

test('planner HTTP contracts require owner credentials and session binding', async () => {
  const f = await fixture(), token = 'planner-test-012345678901234567890123456789'
  const server = personalHttp(f.service, token)
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  try {
    const todo = (await f.invoke('todo_create', { title: 'read a book' })).output as any
    assert.equal((await fetch(base + '/todos')).status, 401)
    assert.equal((await (await fetch(base + '/todos', { headers })).json() as any).todos.length, 1)
    const other = randomUUID(); await f.service.session(other, 'Other')
    assert.equal((await fetch(`${base}/sessions/${other}/todos/${todo.id}`, { method: 'POST', headers, body: JSON.stringify({ status: 'done' }) })).status, 400)
    await f.invoke('reminder_create', { text: 'Read', at: new Date(Date.now() + 600000).toISOString() })
    const reminder = listReminders(f.service.state)[0]!
    const at = new Date(Date.now() + 1200000).toISOString()
    assert.equal((await fetch(`${base}/sessions/${f.session}/reminders/${reminder.id}`, { method: 'POST', headers, body: JSON.stringify({ at, text: 'Read later' }) })).status, 200)
    assert.equal(listReminders(f.service.state)[0]!.due, Date.parse(at))
  } finally { server.close(); server.closeAllConnections(); await f.close() }
})

test('calendar readback is visible to the decision loop as fresh evidence, including older exact ids', async () => {
  const f = await fixture()
  try {
    await f.invoke('phone_calendar_request', { operation: 'create', title: 'Original', start: '2027-03-01T15:00:00+08:00', end: '2027-03-01T16:00:00+08:00' })
    const id = calendarRequests(f.service.state, f.session)[0]!.id, device = randomUUID()
    claimCalendar(f.service.state, f.session, id, device)
    completeCalendar(f.service.state, f.session, id, { device, status: 'succeeded', output: { event: { id: 'real-event', title: 'Original' } }, continue: false })
    const hints = f.agent.options.registry.contextHints!(f.task.id, f.session) as any
    assert.equal(hints.phoneCalendarReceipts[0].id, id)
    assert.equal(hints.phoneCalendarReceipts[0].readbackTool, 'phone_calendar_result')
    for (let i = 0; i < 42; i++) await f.invoke('phone_calendar_request', { operation: 'create', title: `New ${i}`, start: '2027-03-02T15:00:00+08:00', end: '2027-03-02T16:00:00+08:00' })
    const readback = await f.invoke('phone_calendar_result', { id })
    assert.equal((readback.output as any[])[0].result.output.event.id, 'real-event')
    assert.equal(calendarRequests(f.service.state, f.session, id)[0]!.status, 'succeeded')
  } finally { await f.close() }
})

test('calendar claim and lost receipt acknowledgement survive service restarts without replay or duplicate continuation', async () => {
  const f = await fixture()
  let reopened: PersonalService | undefined
  try {
    await f.invoke('phone_calendar_request', { operation: 'create', title: 'Restart check', start: '2027-04-01T15:00:00+08:00', end: '2027-04-01T16:00:00+08:00' })
    const id = calendarRequests(f.service.state, f.session)[0]!.id, device = randomUUID(), root = f.service.state.root
    claimCalendar(f.service.state, f.session, id, device)
    await f.close()
    reopened = new PersonalService({ root, config, image: 'unused' })
    assert.equal(calendarRequests(reopened.state, f.session)[0]!.status, 'running', 'restart does not turn a dispatched mutation back into pending')
    assert.throws(() => claimCalendar(reopened!.state, f.session, id, randomUUID()), /Original device/)
    const receipt = { device, status: 'succeeded' as const, output: { event: { id: 'same-native-event' }, recovered: true }, continue: true }
    completeCalendar(reopened.state, f.session, id, receipt)
    await reopened.close()
    reopened = new PersonalService({ root, config, image: 'unused' })
    completeCalendar(reopened.state, f.session, id, receipt)
    assert.equal(reopened.state.requests(f.session).length, 1)
    assert.equal(reopened.state.requests(f.session)[0]!.id, `calendar-${id}`)
    const events = reopened.state.db.prepare("SELECT COUNT(*) AS n FROM events WHERE session_id=? AND type='calendar.receipt'").get(f.session)!
    assert.equal(events.n, 1)
    assert.equal(calendarRequests(reopened.state, f.session)[0]!.result.output.event.id, 'same-native-event')
  } finally { if (reopened) await reopened.close(); else await f.close() }
})
