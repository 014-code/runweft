import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import os from 'node:os'
import { ServiceState } from '../src/server/state.ts'
import { PushNotifications } from '../src/server/push.ts'
import { readNotifications, taskNotifications } from '../src/server/presentation.ts'
import { PersonalService } from '../src/server/service.ts'
import { personalHttp } from '../src/server/http.ts'
import { ConfigSchema } from '../src/config.ts'

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rw-push-')), state = new ServiceState(root), session = randomUUID()
  state.db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(session, root, new Date().toISOString())
  const task = state.store.task(session, 'push fixture')
  return { root, state, event: (type = 'task.completed') => state.store.event({ type, sessionId: session, taskId: task.id,
    time: new Date().toISOString(), data: { text: 'Private task text must not enter push payload' } }) }
}
const device = () => ({ id: randomUUID(), token: 'ExpoPushToken[test-only-token]', origin: 'https://agent.example.com' })
test('push registers from current cursor, preserves cursor on reconnect and records provider receipts', async () => {
  const f = await fixture(), d = device(), calls: any[] = []
  const push = new PushNotifications(f.state, async (url, options) => {
    calls.push({ url, body: JSON.parse(String(options!.body)) })
    return Response.json({ data: String(url).endsWith('send') ? { status: 'ok', id: 'ticket-1' } : { 'ticket-1': { status: 'ok' } } })
  })
  try {
    f.event(); push.register(d); await push.tick(); assert.equal(calls.length, 0)
    f.event(); await push.tick(); assert.equal(calls.length, 1)
    assert.equal(calls[0].body.to, d.token); assert.ok(!JSON.stringify(calls[0]).includes('Private task'))
    assert.equal(push.status().recent[0]!.status, 'accepted')
    push.register(d); await push.tick(); assert.equal(calls.length, 1)
    f.state.db.prepare('UPDATE service_push_deliveries SET updated=?').run(Date.now() - 16000)
    await push.tick(); assert.equal(push.status().recent[0]!.status, 'provider_delivered')
    assert.equal(calls.length, 2)
  } finally { await push.close(); f.state.close() }
})
test('unknown sends are not replayed across restart, read events and OS reminders do not produce remote banners', async () => {
  const f = await fixture(), d = device(); let calls = 0
  const push = new PushNotifications(f.state, async () => { calls++; throw Error('connection lost after request') })
  push.register(d); f.event(); await push.tick()
  assert.equal(push.status().recent[0]!.status, 'unknown'); assert.equal(calls, 1)
  await push.close(); f.state.close()
  const state = new ServiceState(f.root), reopened = new PushNotifications(state, async () => { calls++; return Response.json({}) })
  try {
    await reopened.tick(); assert.equal(calls, 1)
    const session = String(state.db.prepare('SELECT id FROM sessions LIMIT 1').get()!.id)
    state.store.event({ type: 'task.completed', sessionId: session, time: new Date().toISOString(), data: {} })
    readNotifications(state, { through: taskNotifications(state).cursor })
    state.store.event({ type: 'reminder.due', sessionId: session, time: new Date().toISOString(), data: { occurrence: 'scheduled' } })
    await reopened.tick(); assert.equal(calls, 1)
    reopened.remove(d.id); assert.equal(reopened.status().devices.length, 0)
  } finally { await reopened.close(); state.close() }
})
test('push HTTP routes require owner, reject malformed tokens and never expose a registered token', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rw-push-http-'))
  const service = new PersonalService({ root, config: ConfigSchema.parse({ memory: false }), image: 'unused' }), token = 'owner-test-credential'
  const server = personalHttp(service, token); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/`, d = device()
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  try {
    assert.equal((await fetch(base + 'push/devices')).status, 401)
    assert.equal((await fetch(base + 'memory')).status, 401)
    assert.equal((await fetch(base + 'push/devices', { method: 'POST', headers, body: JSON.stringify({ ...d, token: 'bad' }) })).status, 400)
    assert.equal((await fetch(base + 'push/devices', { method: 'POST', headers, body: JSON.stringify(d) })).status, 200)
    const status = await (await fetch(base + 'push/devices', { headers })).text()
    assert.ok(!status.includes(d.token)); assert.ok(status.includes(d.id))
    assert.equal((await fetch(base + `push/devices/${d.id}`, { method: 'DELETE', headers })).status, 200)
    assert.deepEqual(await (await fetch(base + 'memory', { headers })).json(), { enabled: false, results: [], total: 0 })
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await service.close() }
})

test('revoking a device during an in-flight send cannot restore its registration or receipts', async () => {
  const f = await fixture(), d = device(); let ready!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { ready = resolve }), pending = new Promise<void>(resolve => { release = resolve })
  const push = new PushNotifications(f.state, async () => { ready(); await pending; return Response.json({ data: { status: 'ok', id: 'old-ticket' } }) })
  try {
    push.register(d); f.event(); const sending = push.tick(); await started
    push.remove(d.id); release(); await sending
    assert.equal(push.status().devices.length, 0); assert.equal(push.status().recent[0]!.status, 'revoked')
  } finally { release(); await push.close(); f.state.close() }
})
