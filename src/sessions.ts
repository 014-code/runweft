import { z } from 'zod'
import type { Store } from './storage.ts'
import { Ledger, digest } from './core/ledger.ts'
import { MemoryStore } from './memory.ts'

const tables = ['sessions', 'session_names', 'tasks', 'messages', 'calls', 'runtime_state', 'runtime_records', 'events', 'memory_jobs'] as const
type Table = typeof tables[number]
const Row = z.record(z.string(), z.union([z.string(), z.number(), z.null()]))
const Archive = z.object({ version: z.literal('runweft-session.v1'), session: z.string().uuid(), digest: z.string(),
  tables: z.record(z.enum(tables), z.array(Row)) }).strict()
export function renameSession(store: Store, id: string, name: string) {
  store.session(id)
  if (!name.trim() || name.length > 200) throw new Error('Session name must contain 1–200 characters')
  store.db.prepare('INSERT INTO session_names VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET name=excluded.name').run(id, name)
}
export function exportSession(store: Store, id: string) {
  const release = store.acquire(id)
  try {
    new Ledger(store); new MemoryStore(store)
    const data = {} as Record<Table, z.infer<typeof Row>[]>
    store.transaction(() => {
      for (const table of tables) {
        const predicate = table === 'sessions' ? 'id=?' : ['session_names', 'tasks', 'messages', 'events', 'memory_jobs'].includes(table)
          ? 'session_id=?' : 'task_id IN (SELECT id FROM tasks WHERE session_id=?)'
        data[table] = store.db.prepare(`SELECT * FROM ${table} WHERE ${predicate} ORDER BY rowid`).all(id) as z.infer<typeof Row>[]
      }
    })
    return { version: 'runweft-session.v1' as const, session: id, digest: digest(data), tables: data }
  } finally { release() }
}
export function importSession(store: Store, value: unknown) {
  new Ledger(store); new MemoryStore(store)
  const archive = Archive.parse(value), data = archive.tables
  if (digest(data) !== archive.digest) throw new Error('Session archive integrity mismatch')
  if (data.sessions.length !== 1 || data.sessions[0]?.id !== archive.session) throw new Error('Archive must contain exactly its declared session')
  if (store.db.prepare('SELECT id FROM sessions WHERE id=?').get(archive.session)) throw new Error('Session already exists; no data overwritten')
  const existingMessage = store.db.prepare('SELECT id FROM messages WHERE id=?')
  if (data.messages.some(row => existingMessage.get(row.id!))) throw new Error('Message source IDs collide. Import into a fresh RUNWEFT_HOME to preserve original provenance; no data overwritten.')
  const tasks = new Set(data.tasks.map(row => row.id))
  for (const [table, rows] of Object.entries(data)) for (const row of rows) {
    if ('session_id' in row && row.session_id !== archive.session) throw new Error(`Cross-session row in ${table}`)
    if ('task_id' in row && row.task_id !== null && !tasks.has(row.task_id)) throw new Error(`Cross-task row in ${table}`)
  }
  store.transaction(() => {
    for (const table of tables) {
      const columns = new Set(store.db.prepare(`PRAGMA table_info(${table})`).all().map(row => String(row.name)))
      for (const original of data[table]) {
        const row = { ...original }
        if (table === 'events' || table === 'runtime_records') delete row[table === 'events' ? 'id' : 'sequence']
        if (table === 'tasks' && row.status === 'running') row.status = 'interrupted'
        // Imported background observation jobs are never dispatched automatically.
        if (table === 'memory_jobs' && ['queued', 'dispatched'].includes(String(row.status))) { row.status = 'imported'; row.result = 'Imported job retained for inspection; not dispatched' }
        const keys = Object.keys(row)
        if (!keys.length || keys.some(key => !columns.has(key))) throw new Error(`Unknown archive field in ${table}`)
        store.db.prepare(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`).run(...keys.map(key => row[key]!))
      }
    }
    // Restore interrupted calls conservatively without ever executing a tool.
    // Avoid nested transactions: recovery is applied below in this transaction.
    store.db.prepare("UPDATE calls SET status=CASE WHEN kind='model' THEN 'failed' ELSE 'unknown' END WHERE status='running' AND task_id IN (SELECT id FROM tasks WHERE session_id=?)").run(archive.session)
    if (store.db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Imported archive has invalid references')
  })
  return archive.session
}
export function deleteSession(store: Store, id: string) {
  const release = store.acquire(id)
  try {
    store.recover(id)
    if (store.unknown(id).length) throw new Error('Session has unresolved operations; keep its responsibility record and export it before resolving/deleting')
    store.transaction(() => {
      for (const table of [...tables].reverse()) {
        const exists = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table)
        if (!exists) continue
        const predicate = table === 'sessions' ? 'id=?' : ['session_names', 'tasks', 'messages', 'events', 'memory_jobs'].includes(table)
          ? 'session_id=?' : 'task_id IN (SELECT id FROM tasks WHERE session_id=?)'
        store.db.prepare(`DELETE FROM ${table} WHERE ${predicate}`).run(id)
      }
    })
    return { deleted: id, userFilesDeleted: false, longTermMemoriesDeleted: false }
  } finally { release() }
}
