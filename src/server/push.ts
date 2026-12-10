import { z } from 'zod'
import type { ServiceState } from './state.ts'
import { taskNotifications } from './presentation.ts'

export const PushDevice = z.object({ id: z.string().uuid(), token: z.string().regex(/^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]$/),
  origin: z.string().url().refine(value => { const u = new URL(value); return !u.username && !u.password && u.pathname === '/' && !u.search && !u.hash &&
    (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '10.0.2.2'].includes(u.hostname))) }) }).strict()
type Device = { id: string; token: string; origin: string; cursor: number }
type Ticket = { device: string; event: number; ticket: string; updated: number }
const endpoint = 'https://exp.host/--/api/v2/push/'
const Receipt = z.object({ status: z.enum(['ok', 'error']), id: z.string().optional(), details: z.object({ error: z.string().optional() }).optional() })

// Event IDs are the outbox key. An interrupted send is unknown, never silently replayed.
export class PushNotifications {
  private pending?: Promise<void>
  private receiptChecked = 0
  private closed = false
  private state: ServiceState
  private transport: typeof fetch
  constructor(state: ServiceState, transport: typeof fetch = fetch) {
    this.state = state; this.transport = transport
    state.db.exec(`CREATE TABLE IF NOT EXISTS service_push_devices(id TEXT PRIMARY KEY,token TEXT NOT NULL UNIQUE,origin TEXT NOT NULL,cursor INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS service_push_deliveries(device TEXT NOT NULL,event INTEGER NOT NULL,status TEXT NOT NULL,ticket TEXT,updated INTEGER NOT NULL,error TEXT,PRIMARY KEY(device,event));
      CREATE INDEX IF NOT EXISTS service_push_pending ON service_push_deliveries(status,updated);
      UPDATE service_push_deliveries SET status='unknown' WHERE status='sending';`)
  }
  register(input: z.infer<typeof PushDevice>) {
    const device = PushDevice.parse(input)
    const cursor = Number(this.state.db.prepare('SELECT COALESCE(MAX(id),0) AS id FROM events').get()!.id)
    this.state.store.transaction(() => {
      const previous = this.state.db.prepare('SELECT token FROM service_push_devices WHERE id=?').get(device.id)
      if (previous && previous.token !== device.token) this.state.db.prepare("UPDATE service_push_deliveries SET status='revoked' WHERE device=? AND status='accepted'").run(device.id)
      this.state.db.prepare('DELETE FROM service_push_devices WHERE token=? AND id<>?').run(device.token, device.id)
      this.state.db.prepare(`INSERT INTO service_push_devices VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET token=excluded.token,origin=excluded.origin,
        cursor=CASE WHEN token=excluded.token THEN cursor ELSE excluded.cursor END`).run(device.id, device.token, device.origin, cursor)
    })
    return { registered: true }
  }
  remove(id: string) {
    this.state.store.transaction(() => {
      this.state.db.prepare('DELETE FROM service_push_devices WHERE id=?').run(id)
      this.state.db.prepare("UPDATE service_push_deliveries SET status='revoked' WHERE device=? AND status='accepted'").run(id)
    })
    return { registered: false }
  }
  devices() { return this.state.db.prepare('SELECT id,cursor FROM service_push_devices').all() }
  status() {
    return { devices: this.devices(),
      recent: this.state.db.prepare('SELECT device,event,status,updated,error FROM service_push_deliveries ORDER BY updated DESC LIMIT 20').all() }
  }
  tick() { return this.closed ? Promise.resolve() : this.pending ??= this.pump().catch(() => { /* Durable status holds failure; no token is logged. */ }).finally(() => { this.pending = undefined }) }
  async close() { this.closed = true; await this.pending }
  private async request(route: string, body: unknown) {
    const response = await this.transport(endpoint + route, { method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json', ...(process.env.RUNWEFT_EXPO_ACCESS_TOKEN ? { Authorization: `Bearer ${process.env.RUNWEFT_EXPO_ACCESS_TOKEN}` } : {}) }, body: JSON.stringify(body) })
    if (!response.ok) throw new Error('Push transport rejected request')
    return await response.json() as { data: unknown }
  }
  private async pump() {
    const db = this.state.db, now = Date.now()
    const pending = db.prepare("SELECT device,event,ticket,updated FROM service_push_deliveries WHERE status='accepted' AND updated<? LIMIT 100").all(now - 15000) as Ticket[]
    if (pending.length && now - this.receiptChecked >= 15000) {
      this.receiptChecked = now
      try {
        const response = await this.request('getReceipts', { ids: pending.map(row => row.ticket) })
        const receipts = z.record(z.string(), Receipt).parse(response.data)
        for (const row of pending) {
          const receipt = receipts[row.ticket]
          if (receipt) {
            db.prepare('UPDATE service_push_deliveries SET status=?,updated=?,error=? WHERE device=? AND event=?')
              .run(receipt.status === 'ok' ? 'provider_delivered' : 'failed', now, receipt.details?.error ?? null, row.device, row.event)
            if (receipt.details?.error === 'DeviceNotRegistered') this.remove(row.device)
          } else if (now - row.updated > 86400000) db.prepare("UPDATE service_push_deliveries SET status='unknown' WHERE device=? AND event=?").run(row.device, row.event)
        }
      } catch { /* Receipt lookups have no notification side effect; poll later. */ }
    }
    for (const device of db.prepare('SELECT * FROM service_push_devices').all() as Device[]) {
      const feed = taskNotifications(this.state, device.cursor)
      for (const item of feed.items) {
        if (this.closed) return
        // Reminders are already scheduled by the OS. Read events need no banner.
        if (item.read || item.status === 'reminder') { db.prepare('UPDATE service_push_devices SET cursor=? WHERE id=?').run(item.id, device.id); continue }
        this.state.store.transaction(() => {
          db.prepare("INSERT INTO service_push_deliveries(device,event,status,updated) VALUES(?,?,'sending',?)").run(device.id, item.id, Date.now())
          db.prepare('UPDATE service_push_devices SET cursor=? WHERE id=?').run(item.id, device.id)
        })
        try {
          const response = await this.request('send', { to: device.token, title: item.title, body: '打开 Runweft 查看任务进度', channelId: 'tasks',
            data: { session: item.session, server: device.origin, notificationId: item.id } })
          const receipt = Receipt.parse(response.data)
          if (db.prepare('SELECT token FROM service_push_devices WHERE id=?').get(device.id)?.token !== device.token) {
            db.prepare("UPDATE service_push_deliveries SET status='revoked' WHERE device=? AND event=?").run(device.id, item.id); break
          }
          const status = receipt.status === 'ok' && receipt.id ? 'accepted' : 'failed'
          db.prepare('UPDATE service_push_deliveries SET status=?,ticket=?,error=?,updated=? WHERE device=? AND event=?')
            .run(status, receipt.id ?? null, receipt.details?.error ?? null, Date.now(), device.id, item.id)
          if (receipt.details?.error === 'DeviceNotRegistered') { this.remove(device.id); break }
        } catch { db.prepare("UPDATE service_push_deliveries SET status='unknown',updated=? WHERE device=? AND event=?").run(Date.now(), device.id, item.id) }
      }
    }
  }
}
