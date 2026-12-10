import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { Store } from '../storage.ts'
import { initializeReminders } from './reminders.ts'
import { initializeTodos } from './todos.ts'
import { initializeCalendar } from './calendar.ts'

export type RequestRow = { id: string; session: string; prompt: string; mode: string; status: string; task: string | null; created: string; error: string | null }
export class ServiceState {
  readonly store: Store
  readonly root: string
  private readonly owner: DatabaseSync
  constructor(root: string) {
    this.root = root
    mkdirSync(root, { recursive: true, mode: 0o700 })
    this.owner = new DatabaseSync(path.join(root, 'service-owner.sqlite3'))
    try { this.owner.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE') }
    catch { this.owner.close(); throw new Error('Another Runweft service owns this data directory') }
    try {
      this.store = new Store(root)
      this.store.db.exec(`
        CREATE TABLE IF NOT EXISTS service_requests(
          id TEXT PRIMARY KEY, digest TEXT NOT NULL, session TEXT NOT NULL REFERENCES sessions(id),
          prompt TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL, task TEXT,
          created TEXT NOT NULL, error TEXT);
        CREATE TABLE IF NOT EXISTS service_schedules(
          id TEXT PRIMARY KEY, digest TEXT NOT NULL, session TEXT NOT NULL REFERENCES sessions(id),
          prompt TEXT NOT NULL, due INTEGER NOT NULL, interval_ms INTEGER, enabled INTEGER NOT NULL DEFAULT 1);
        CREATE TABLE IF NOT EXISTS service_deliveries(
          id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id), file TEXT NOT NULL,
          sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending');
        CREATE TABLE IF NOT EXISTS service_notification_reads(event INTEGER PRIMARY KEY REFERENCES events(id),read_at TEXT NOT NULL);
      `)
      initializeReminders(this)
      initializeTodos(this)
      initializeCalendar(this)
    } catch (error) { this.owner.close(); throw error }
  }
  get db() { return this.store.db }
  request(id: string) { return this.db.prepare('SELECT * FROM service_requests WHERE id=?').get(id) as RequestRow | undefined }
  submit(id: string, session: string, prompt: string, mode = 'message') {
    this.store.session(session)
    const digest = createHash('sha256').update(JSON.stringify({ session, prompt, mode })).digest('hex')
    const old = this.db.prepare('SELECT digest FROM service_requests WHERE id=?').get(id)
    if (old && old.digest !== digest) throw new Error('Request ID is already bound to different content')
    if (!old) this.db.prepare('INSERT INTO service_requests VALUES(?,?,?,?,?,?,NULL,?,NULL)')
      .run(id, digest, session, prompt, mode, 'queued', new Date().toISOString())
    return this.request(id)!
  }
  next() { return this.db.prepare("SELECT * FROM service_requests WHERE status='queued' ORDER BY rowid LIMIT 1").get() as RequestRow | undefined }
  requests(session: string) { return this.db.prepare('SELECT * FROM service_requests WHERE session=? ORDER BY rowid DESC LIMIT 100').all(session) as RequestRow[] }
  set(id: string, status: string, error: string | null = null) { this.db.prepare('UPDATE service_requests SET status=?,error=? WHERE id=?').run(status, error, id) }
  close() { this.store.close(); this.owner.close() }
}
