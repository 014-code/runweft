import { createHash } from 'node:crypto'
import { z } from 'zod'
import { defineTool, type Registry } from '../tools/registry.ts'
import { ToolPreconditionError, type ToolContext } from '../contracts.ts'
import type { ServiceState } from './state.ts'

export const reminderZone = 'Asia/Shanghai'
export type Reminder = { id: string; session: string; source_call: string; text: string; due: number;
  status: 'active' | 'fired' | 'cancelled' | 'done'; created: string }
export function initializeReminders(state: ServiceState) {
  state.db.exec(`CREATE TABLE IF NOT EXISTS service_reminders(
    id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id), source_call TEXT NOT NULL UNIQUE,
    text TEXT NOT NULL, due INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active', created TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS service_reminders_due ON service_reminders(status,due);`)
}
export function listReminders(state: ServiceState, session?: string) {
  return state.db.prepare(`SELECT * FROM service_reminders ${session ? 'WHERE session=?' : ''}
    ORDER BY CASE WHEN status='active' THEN 0 ELSE 1 END,
    CASE WHEN status='active' THEN due ELSE -due END,id LIMIT 200`)
    .all(...(session ? [session] : [])) as unknown as Reminder[]
}
export function updateReminder(state: ServiceState, session: string, id: string, status: 'cancelled' | 'done') {
  const row = state.db.prepare('SELECT * FROM service_reminders WHERE id=? AND session=?').get(id, session)
  if (!row) throw new Error('Reminder not found in this conversation')
  if (row.status !== status && ['done', 'cancelled'].includes(String(row.status))) throw new Error(`Reminder is already ${row.status}`)
  state.db.prepare('UPDATE service_reminders SET status=? WHERE id=? AND session=?').run(status, id, session)
  return state.db.prepare('SELECT * FROM service_reminders WHERE id=?').get(id)!
}
export function editReminder(state: ServiceState, session: string, id: string, change: { text?: string; at?: string; status?: 'cancelled' | 'done' }) {
  if (change.status) return updateReminder(state, session, id, change.status)
  const row = state.db.prepare('SELECT * FROM service_reminders WHERE id=? AND session=?').get(id, session)
  if (!row) throw new Error('Reminder not found in this conversation')
  if (['cancelled', 'done'].includes(String(row.status))) throw new Error('Cannot edit a cancelled or completed reminder')
  const due = change.at ? Date.parse(change.at) : Number(row.due)
  if (change.at && (!Number.isFinite(due) || due <= Date.now())) throw new ToolPreconditionError('Reminder time must be in the future')
  state.db.prepare('UPDATE service_reminders SET text=?,due=?,status=? WHERE id=?').run(change.text ?? String(row.text), due, change.at ? 'active' : String(row.status), id)
  return state.db.prepare('SELECT * FROM service_reminders WHERE id=?').get(id)!
}

export function reminderContext(state: ServiceState, session: string, context: ToolContext) {
  if (context.sessionId !== session || !context.callId) throw new ToolPreconditionError('Reminder requires its original session and call identity')
  const call = state.db.prepare('SELECT c.task_id FROM calls c JOIN tasks t ON t.id=c.task_id WHERE c.id=? AND t.session_id=?').get(context.callId, session)
  if (!call || call.task_id !== context.taskId) throw new ToolPreconditionError('Reminder original call does not belong to the current task')
  context.signal.throwIfAborted()
}
export function createReminder(state: ServiceState, session: string, call: string, text: string, at: string) {
  const id = createHash('sha256').update(`reminder:${call}`).digest('hex')
  const existing = state.db.prepare('SELECT * FROM service_reminders WHERE id=? AND session=?').get(id, session)
  if (existing) return existing
  const due = Date.parse(at)
  if (!Number.isFinite(due) || due <= Date.now()) throw new ToolPreconditionError('Reminder time must be in the future; check the current Beijing clock')
  state.db.prepare('INSERT INTO service_reminders(id,session,source_call,text,due,created) VALUES(?,?,?,?,?,?)')
    .run(id, session, call, text, due, new Date().toISOString())
  return { ...state.db.prepare('SELECT * FROM service_reminders WHERE id=?').get(id), timeZone: reminderZone,
    localTime: new Date(due).toLocaleString('zh-CN', { timeZone: reminderZone, hour12: false }) }
}

// Same transaction owns the occurrence, its conversation receipt and fired
// status. No model call or task queue wait is needed when a reminder fires.
export function fireReminders(state: ServiceState, now = Date.now()) {
  const rows = state.db.prepare("SELECT * FROM service_reminders WHERE status='active' AND due<=? ORDER BY due LIMIT 100").all(now) as unknown as Reminder[]
  for (const row of rows) state.store.transaction(() => {
    const current = state.db.prepare("SELECT * FROM service_reminders WHERE id=? AND status='active' AND due=?").get(row.id, row.due)
    if (!current) return
    // A todo edited from another conversation keeps its original source thread.
    // source_call remains the actual edit call; the linked todo owns provenance.
    const original = state.db.prepare(`SELECT c.task_id FROM calls c JOIN tasks t ON t.id=c.task_id WHERE c.id=? AND t.session_id=?
      UNION ALL SELECT c.task_id FROM service_todos d JOIN calls c ON c.id=d.source_call
      WHERE d.reminder=? AND d.session=? LIMIT 1`).get(row.source_call, row.session, row.id, row.session)
    if (!original) throw new Error('Reminder original call is missing')
    const text = `提醒：${row.text}`, task = String(original.task_id)
    state.store.message(row.session, task, { role: 'assistant', content: JSON.stringify({ type: 'answer', text, artifacts: [] }) })
    state.store.event({ sessionId: row.session, taskId: task, type: 'reminder.due', time: new Date(now).toISOString(),
      data: { text, reminderId: row.id, due: row.due, occurrence: `${row.id}:${row.due}` } })
    state.db.prepare("UPDATE service_reminders SET status='fired' WHERE id=?").run(row.id)
  })
}

const Create = z.object({ text: z.string().trim().min(1).max(500),
  at: z.string().datetime({ offset: true }).describe('Absolute ISO datetime with timezone. Interpret human time in Asia/Shanghai; +08:00 is Beijing time.') }).strict()
export function registerReminders(registry: Registry, state: ServiceState, session: string) {
  const requireContext = (context: ToolContext) => reminderContext(state, session, context)
  const create = defineTool('reminder_create', 'Create a real personal reminder, not a command or model task. Current Beijing clock is in adapterHints. Resolve relative dates using that clock; ask if the user time is ambiguous. at requires an explicit offset. This version supports one-time reminders only; do not promise recurrence. Confirm the returned id, Beijing due time and text. It fires into this conversation without a model call. Mobile background delivery requires prior synchronization and OS notification permission.',
    Create, async (args, context) => {
      requireContext(context); context.signal.throwIfAborted()
      return { ok: true, output: createReminder(state, session, context.callId!, args.text, args.at) }
    }, 'write')
  create.inspect = async (_args, context) => {
    requireContext(context)
    const row = state.db.prepare('SELECT * FROM service_reminders WHERE source_call=? AND session=?').get(context.callId!, session)
    return { ok: true, executionEnded: true, output: { kind: 'original_reminder_readback', exists: !!row, reminder: row ?? null } }
  }
  registry.add(create)
  registry.add(defineTool('reminder_list', 'List owner reminders across conversations (scope=all) or this conversation. Includes actual Beijing clock and source session. Use actual ids for edits.',
    z.object({ scope: z.enum(['session', 'all']).default('session') }).strict(), async args => ({ ok: true, output: { timeZone: reminderZone, now: new Date().toISOString(),
      beijingTime: new Date().toLocaleString('zh-CN', { timeZone: reminderZone, hour12: false }), reminders: listReminders(state, args.scope === 'all' ? undefined : session) } })))
  const update = defineTool('reminder_update', 'Edit reminder text/time, cancel or mark done. Read id and source session from reminder_list; omit session for current conversation. at resets fired reminder to active; it must be in the future. Mobile replaces the old alarm after synchronization.',
    z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), session: z.string().uuid().optional(), text: z.string().trim().min(1).max(500).optional(),
      at: z.string().datetime({ offset: true }).optional(), status: z.enum(['cancelled', 'done']).optional() }).strict()
      .refine(a => !!(a.text || a.at || a.status), 'Provide a change').refine(a => !(a.status && (a.text || a.at)), 'Change content/time or status, separately'),
    async (args, context) => { requireContext(context); return { ok: true, output: editReminder(state, args.session ?? session, args.id, args) } }, 'write')
  update.inspect = async (raw, context) => {
    requireContext(context)
    const { id, session: target } = raw as { id: string; session?: string }
    return { ok: true, executionEnded: true, output: { kind: 'original_reminder_readback', reminder:
      state.db.prepare('SELECT * FROM service_reminders WHERE id=? AND session=?').get(id, target ?? session) ?? null } }
  }
  registry.add(update)
}
