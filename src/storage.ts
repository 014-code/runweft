import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, openSync, readFileSync, writeFileSync, closeSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Message, TaskStatus, Event } from './contracts.ts'

export type Task = { id: string; session_id: string; status: TaskStatus; prompt: string; created_at: string }
export class Store {
  readonly db: DatabaseSync
  readonly root: string
  encode(value: unknown) { return JSON.stringify(value) }
  constructor(root: string) {
    this.root = root
    mkdirSync(root, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(path.join(root, 'sessions.sqlite3'))
    const version = Number(this.db.prepare('PRAGMA user_version').get()!.user_version)
    if (version > 2) { this.db.close(); throw new Error(`Unsupported Runweft storage version ${version}; no reset performed`) }
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,cwd TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id),status TEXT NOT NULL,prompt TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id),task_id TEXT NOT NULL REFERENCES tasks(id),role TEXT NOT NULL,content TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS calls(id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),kind TEXT NOT NULL,name TEXT NOT NULL,args TEXT NOT NULL,status TEXT NOT NULL,result TEXT);
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,session_id TEXT NOT NULL,task_id TEXT,type TEXT NOT NULL,time TEXT NOT NULL,data TEXT NOT NULL);`)
    const integrity = this.db.prepare('PRAGMA integrity_check').all()
    if (integrity.some(row => row.integrity_check !== 'ok') || this.db.prepare('PRAGMA foreign_key_check').all().length) {
      this.db.close(); throw new Error('Runweft storage integrity check failed; no task dispatched and no data reset')
    }
    if (!this.db.prepare('PRAGMA table_info(messages)').all().some(row => row.name === 'media')) this.db.exec('ALTER TABLE messages ADD COLUMN media TEXT')
    this.db.exec('CREATE TABLE IF NOT EXISTS session_names(session_id TEXT PRIMARY KEY REFERENCES sessions(id),name TEXT NOT NULL)')
    if (version < 2) this.db.exec('PRAGMA user_version=2')
  }
  createSession(cwd: string) {
    const id = randomUUID()
    this.db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(id, path.resolve(cwd), new Date().toISOString())
    return id
  }
  sessions() { return this.db.prepare('SELECT s.*,n.name FROM sessions s LEFT JOIN session_names n ON n.session_id=s.id ORDER BY created_at DESC LIMIT 100').all() }
  session(id: string) {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id=?').get(id)
    if (!row) throw new Error(`Session not found: ${id}`)
    return row as unknown as { id: string; cwd: string; created_at: string }
  }
  acquire(id: string): () => void {
    this.session(id)
    const lock = path.join(this.root, `${id}.lock`)
    const create = () => {
      const fd = openSync(lock, 'wx', 0o600)
      try { writeFileSync(fd, String(process.pid)) } finally { closeSync(fd) }
    }
    try { create() }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const pid = Number(readFileSync(lock, 'utf8'))
      if (!Number.isInteger(pid) || pid <= 0) throw new Error('Session lock is invalid; inspect it before continuing')
      try { process.kill(pid, 0) }
      catch (probe) {
        if ((probe as NodeJS.ErrnoException).code !== 'ESRCH') throw probe
        unlinkSync(lock); create()
        return () => unlinkSync(lock)
      }
      throw new Error('Session is already active in another process')
    }
    return () => unlinkSync(lock)
  }
  task(sessionId: string, prompt: string): Task {
    const task = { id: randomUUID(), session_id: sessionId, status: 'running' as const, prompt, created_at: new Date().toISOString() }
    this.db.prepare('INSERT INTO tasks VALUES(?,?,?,?,?)').run(task.id, sessionId, task.status, prompt, task.created_at)
    return task
  }
  latestTask(session: string): Task | undefined {
    return this.db.prepare('SELECT * FROM tasks WHERE session_id=? ORDER BY rowid DESC LIMIT 1').get(session) as unknown as Task | undefined
  }
  setStatus(task: string, status: TaskStatus) { this.db.prepare('UPDATE tasks SET status=? WHERE id=?').run(status, task) }
  message(session: string, task: string, message: Message) {
    this.db.prepare('INSERT INTO messages(session_id,task_id,role,content,media) VALUES(?,?,?,?,?)').run(session, task, message.role, message.content, message.media ? this.encode(message.media) : null)
  }
  messages(session: string): Message[] {
    return this.messageRows(session).map(({ role, content, media }) => ({ role, content, ...(media ? { media } : {}) }))
  }
  messageRows(session: string) {
    return this.db.prepare('SELECT id,task_id,role,content,media FROM messages WHERE session_id=? ORDER BY id').all(session)
      .map(row => ({ ...row, media: row.media ? JSON.parse(String(row.media)) : undefined })) as unknown as { id: number; task_id: string; role: Message['role']; content: string; media?: Message['media'] }[]
  }
  transaction<T>(run: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try { const value = run(); this.db.exec('COMMIT'); return value }
    catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  beginCall(task: string, kind: 'model' | 'tool', name: string, args: unknown) {
    const id = randomUUID()
    this.db.prepare('INSERT INTO calls VALUES(?,?,?,?,?,?,NULL)').run(id, task, kind, name, JSON.stringify(args), 'running')
    return id
  }
  endCall(id: string, status: 'succeeded' | 'failed' | 'unknown', result: unknown) {
    this.db.prepare('UPDATE calls SET status=?,result=? WHERE id=? AND status=?').run(status, JSON.stringify(result), id, 'running')
  }
  recover(session: string) {
    // Only called while holding this session's writer lock. Never replay a tool.
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const readClause = this.db.prepare("SELECT name FROM sqlite_master WHERE name='runtime_records'").get()
        ? " OR id IN (SELECT json_extract(body,'$.callId') FROM runtime_records WHERE kind='attempt' AND json_extract(body,'$.effect')='read')" : ''
      this.db.prepare(`UPDATE calls SET status=CASE WHEN kind='model' ${readClause} THEN 'failed' ELSE 'unknown' END,result=? WHERE status='running' AND task_id IN (SELECT id FROM tasks WHERE session_id=?)`)
        .run(JSON.stringify({ reason: 'Process exited before a durable result. No operation was replayed.' }), session)
      this.db.prepare("UPDATE tasks SET status='interrupted' WHERE session_id=? AND status='running'").run(session)
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  unknown(session: string) {
    const hasRuntime = this.db.prepare("SELECT name FROM sqlite_master WHERE name='runtime_records'").get()
    const unresolved = hasRuntime ? " OR calls.id IN (SELECT json_extract(body,'$.callId') FROM runtime_records WHERE kind='unresolved_effect')" : ''
    const calls = this.db.prepare(`SELECT calls.rowid AS sequence,calls.id,calls.task_id,calls.name,calls.args,calls.result FROM calls JOIN tasks ON tasks.id=calls.task_id WHERE tasks.session_id=? AND calls.kind='tool' AND (calls.status='unknown' ${unresolved})`).all(session)
    if (!hasRuntime) return calls
    const resolved = new Set(this.db.prepare("SELECT r.body FROM runtime_records r JOIN tasks t ON t.id=r.task_id WHERE t.session_id=? AND r.kind='resolution'").all(session)
      .map(row => JSON.parse(String(row.body)).callId))
    return calls.filter(row => !resolved.has(row.id))
  }
  event(event: Event) {
    this.db.prepare('INSERT INTO events(session_id,task_id,type,time,data) VALUES(?,?,?,?,?)')
      .run(event.sessionId, event.taskId ?? null, event.type, event.time, JSON.stringify(event.data))
  }
  close() { this.db.close() }
}
