import { createHash } from 'node:crypto'
import { z } from 'zod'
import { defineTool, type Registry } from '../tools/registry.ts'
import { createReminder, editReminder, reminderContext, updateReminder } from './reminders.ts'
import type { ServiceState } from './state.ts'

export function initializeTodos(state: ServiceState) {
  state.db.exec(`CREATE TABLE IF NOT EXISTS service_todos(id TEXT PRIMARY KEY,session TEXT NOT NULL REFERENCES sessions(id),
    source_call TEXT NOT NULL UNIQUE,title TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'open',due INTEGER,
    reminder TEXT REFERENCES service_reminders(id),created TEXT NOT NULL);`)
}
export function listTodos(state: ServiceState, session?: string, includeClosed = false) {
  return state.db.prepare(`SELECT t.*,r.due AS remind_at,r.status AS reminder_status FROM service_todos t
    LEFT JOIN service_reminders r ON r.id=t.reminder WHERE ${session ? 't.session=? AND' : ''} ${includeClosed ? '1=1' : "t.status='open'"}
    ORDER BY t.status, t.due IS NULL,t.due,t.created LIMIT 200`).all(...(session ? [session] : []))
}
const Fields = { title: z.string().trim().min(1).max(500).optional(), dueAt: z.string().datetime({ offset: true }).nullable().optional(),
  remindAt: z.string().datetime({ offset: true }).nullable().optional() }
export function changeTodo(state: ServiceState, session: string, id: string, call: string,
  change: { title?: string; dueAt?: string | null; remindAt?: string | null; status?: 'open' | 'done' | 'cancelled' }) {
  return state.store.transaction(() => {
    const row = state.db.prepare('SELECT * FROM service_todos WHERE id=? AND session=?').get(id, session)
    if (!row) throw new Error('Todo not found in this conversation')
    let reminder = row.reminder ? String(row.reminder) : null
    const title = change.title ?? String(row.title), status = change.status ?? String(row.status)
    if (status !== 'open' || change.remindAt === null) {
      if (reminder) {
        const old = state.db.prepare('SELECT status FROM service_reminders WHERE id=?').get(reminder)
        if (old && !['done', 'cancelled'].includes(String(old.status))) updateReminder(state, session, reminder, status === 'done' ? 'done' : 'cancelled')
      }
      if (change.remindAt === null) reminder = null
    } else if (change.remindAt || change.title) {
      const old = reminder ? state.db.prepare('SELECT status FROM service_reminders WHERE id=?').get(reminder) : undefined
      if (old && !['done', 'cancelled'].includes(String(old.status))) editReminder(state, session, reminder!, { text: title, at: change.remindAt ?? undefined })
      else if (change.remindAt) reminder = String(createReminder(state, session, call, title, change.remindAt).id)
    }
    state.db.prepare('UPDATE service_todos SET title=?,status=?,due=?,reminder=? WHERE id=?').run(title, status,
      change.dueAt === undefined ? row.due ?? null : change.dueAt === null ? null : Date.parse(change.dueAt), reminder, id)
    return listTodos(state, session, true).find(t => t.id === id)!
  })
}
export function registerTodos(registry: Registry, state: ServiceState, session: string) {
  const create = defineTool('todo_create', 'Save a personal todo. Title is required; deadline dueAt and notification remindAt are independent and optional. Human times use Asia/Shanghai. No time is needed for an unscheduled todo. A reminder firing does not complete the todo.',
    z.object({ ...Fields, title: z.string().trim().min(1).max(500) }).strict(), async (args, context) => {
      reminderContext(state, session, context)
      const id = createHash('sha256').update(`todo:${context.callId}`).digest('hex')
      return state.store.transaction(() => {
        const existing = state.db.prepare('SELECT id FROM service_todos WHERE id=?').get(id)
        if (!existing) {
          const reminder = args.remindAt ? String(createReminder(state, session, context.callId!, args.title, args.remindAt).id) : null
          state.db.prepare('INSERT INTO service_todos(id,session,source_call,title,due,reminder,created) VALUES(?,?,?,?,?,?,?)')
            .run(id, session, context.callId!, args.title, args.dueAt ? Date.parse(args.dueAt) : null, reminder, new Date().toISOString())
        }
        return { ok: true, output: listTodos(state, session, true).find(t => t.id === id)! }
      })
    }, 'write')
  create.inspect = async (_args, context) => {
    reminderContext(state, session, context)
    return { ok: true, executionEnded: true, output: state.db.prepare('SELECT * FROM service_todos WHERE source_call=? AND session=?').get(context.callId!, session) ?? null }
  }
  registry.add(create)
  registry.add(defineTool('todo_list', 'List personal todos, default all owner conversations, with source session and separate deadline/reminder status. Only unfinished items by default.',
    z.object({ scope: z.enum(['all', 'session']).default('all'), includeClosed: z.boolean().default(false) }).strict(),
    async args => ({ ok: true, output: listTodos(state, args.scope === 'session' ? session : undefined, args.includeClosed) })))
  const update = defineTool('todo_update', 'Edit title, deadline, reminder or status of an existing todo. Use todo_list actual id and source session for cross-conversation edits. null clears a date/reminder; done/cancelled disables its reminder. Reopening does not resurrect old reminders; supply remindAt explicitly.',
    z.object({ ...Fields, id: z.string().regex(/^[a-f0-9]{64}$/), session: z.string().uuid().optional(), status: z.enum(['open', 'done', 'cancelled']).optional() }).strict()
      .refine(a => a.title !== undefined || a.dueAt !== undefined || a.remindAt !== undefined || a.status !== undefined, 'Provide a change'),
    async (args, context) => { reminderContext(state, session, context); return { ok: true, output: changeTodo(state, args.session ?? session, args.id, context.callId!, args) } }, 'write')
  update.inspect = async (raw, context) => {
    reminderContext(state, session, context)
    const args = raw as { id: string; session?: string }
    return { ok: true, executionEnded: true, output: listTodos(state, args.session ?? session, true).find(t => t.id === args.id) ?? null }
  }
  registry.add(update)
}
