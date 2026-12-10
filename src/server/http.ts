import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createReadStream } from 'node:fs'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { createHash, timingSafeEqual } from 'node:crypto'
import path from 'node:path'
import { z } from 'zod'
import { PersonalService } from './service.ts'
import { sessionFile, mime } from './files.ts'
import { fileProof } from '../tools/files.ts'
import { redact } from '../config.ts'
import { activityEvents, taskNotifications, readNotifications } from './presentation.ts'
import { listReminders, editReminder, reminderZone } from './reminders.ts'
import { listTodos, changeTodo } from './todos.ts'
import { calendarRequests, claimCalendar, completeCalendar, CalendarReceipt } from './calendar.ts'
import { PushDevice } from './push.ts'
import { memoryView } from './memory-view.ts'

const Id = z.string().uuid()
const RequestId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/)
const Message = z.object({ id: RequestId, prompt: z.string().max(32000).default(''), mode: z.enum(['message', 'resume']).default('message') }).strict()
const Schedule = z.object({ id: Id, prompt: z.string().trim().min(1).max(32000), due: z.number().int().positive(),
  intervalMs: z.number().int().min(60000).nullable().default(null) }).strict()
async function body(request: IncomingMessage, max = 65536) {
  const chunks: Buffer[] = []; let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > max) throw new Error(`Request exceeds ${max} bytes`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
async function json(request: IncomingMessage) { return JSON.parse((await body(request)).toString('utf8')) }
function authorized(request: IncomingMessage, token: string) {
  const actual = Buffer.from(request.headers.authorization ?? ''), expected = Buffer.from(`Bearer ${token}`)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}
export function personalHttp(service: PersonalService, token: string) {
  const { state } = service
  const safe = (data: unknown) => redact(JSON.stringify(data), [token, ...service.secrets])
  const send = (response: ServerResponse, status: number, data: unknown) => {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    response.end(safe(data))
  }
  return createServer(async (request, response) => {
    response.setHeader('x-content-type-options', 'nosniff')
    response.setHeader('access-control-allow-origin', '*')
    response.setHeader('access-control-allow-headers', 'authorization,content-type,x-file-name')
    response.setHeader('access-control-allow-methods', 'GET,POST,DELETE,OPTIONS')
    if (request.method === 'OPTIONS') { response.writeHead(204); response.end(); return }
    const url = new URL(request.url ?? '/', 'http://localhost'), parts = url.pathname.split('/').filter(Boolean)
    const method = request.method
    if (url.pathname === '/healthz' && method === 'GET') { send(response, 200, { ok: true, name: 'Runweft' }); return }
    if (!authorized(request, token)) { send(response, 401, { error: 'Invalid personal access credential' }); return }
    try {
      if (parts[0] !== 'v1') { send(response, 404, { error: 'Not found' }); return }
      if (parts[1] === 'memory' && parts.length === 2 && method === 'GET') {
        const lifecycle = z.enum(['active', 'all']).parse(url.searchParams.get('state') ?? 'active')
        send(response, 200, await memoryView(state, service.options.config, undefined, lifecycle)); return
      }
      if (parts[1] === 'memory' && parts[2] && parts.length === 3 && method === 'GET') {
        send(response, 200, await memoryView(state, service.options.config, z.string().min(1).max(200).parse(parts[2]))); return
      }
      if (parts[1] === 'push' && parts[2] === 'devices') {
        if (parts.length === 3 && method === 'GET') { send(response, 200, service.push.status()); return }
        if (parts.length === 3 && method === 'POST') { send(response, 200, service.push.register(PushDevice.parse(await json(request)))); return }
        if (parts.length === 4 && method === 'DELETE') { send(response, 200, service.push.remove(Id.parse(parts[3]))); return }
      }
      if (parts[1] === 'todos' && parts.length === 2 && method === 'GET') {
        send(response, 200, { todos: listTodos(state, undefined, url.searchParams.get('closed') === 'true') }); return
      }
      if (parts[1] === 'reminders' && parts.length === 2 && method === 'GET') {
        send(response, 200, { reminders: listReminders(state), timeZone: reminderZone, now: Date.now() }); return
      }
      if (parts[1] === 'notifications' && parts.length === 2 && method === 'GET') {
        const after = url.searchParams.has('after') ? z.coerce.number().int().nonnegative().parse(url.searchParams.get('after')) : undefined
        send(response, 200, { ...taskNotifications(state, after), pushDevices: service.push.devices().map(row => row.id) }); return
      }
      if (parts[1] === 'notifications' && parts[2] === 'read' && parts.length === 3 && method === 'POST') {
        const input = z.union([z.object({ id: z.number().int().positive() }).strict(), z.object({ through: z.number().int().nonnegative() }).strict()]).parse(await json(request))
        send(response, 200, readNotifications(state, input)); return
      }
      if (parts[1] === 'sessions' && parts.length === 2) {
        if (method === 'GET') {
          const sessions = state.db.prepare(`SELECT s.*,n.name,
            (SELECT COALESCE(MAX(id),0) FROM events WHERE session_id=s.id) AS activity,
            (SELECT status FROM service_requests WHERE session=s.id ORDER BY rowid DESC LIMIT 1) AS status
            FROM sessions s LEFT JOIN session_names n ON n.session_id=s.id ORDER BY created_at DESC LIMIT 100`).all()
          send(response, 200, { sessions }); return
        }
        if (method === 'POST') {
          const input = z.object({ id: Id, title: z.string().trim().min(1).max(100) }).strict().parse(await json(request))
          send(response, 200, await service.session(input.id, input.title)); return
        }
      }
      if (parts[1] === 'requests' && parts[3] === 'stop' && method === 'POST') {
        send(response, 200, service.stop(RequestId.parse(parts[2]))); return
      }
      if (parts[1] === 'sessions' && parts[2]) {
        const session = Id.parse(parts[2]), cwd = state.store.session(session).cwd
        if (parts[3] === 'transcriptions' && parts.length === 4 && method === 'POST') {
          if (!/^audio\//i.test(request.headers['content-type'] ?? '')) throw new Error('录音须使用 audio/* Content-Type。')
          const audio = await body(request, 10 * 1024 * 1024), controller = new AbortController()
          const disconnect = () => { if (!response.writableEnded) controller.abort() }
          response.on('close', disconnect)
          try { send(response, 200, await service.speech.transcribe(audio, controller.signal)) }
          finally { response.off('close', disconnect) }
          return
        }
        if (parts[3] === 'calendar' && parts[4] && method === 'POST') {
          const id = z.string().regex(/^[a-f0-9]{64}$/).parse(parts[4])
          if (parts[5] === 'claim') {
            const input = z.object({ device: Id }).strict().parse(await json(request))
            send(response, 200, claimCalendar(state, session, id, input.device)); return
          }
          const receipt = CalendarReceipt.parse(await json(request))
          send(response, 200, completeCalendar(state, session, id, receipt)); service.tick(); return
        }
        if (parts[3] === 'todos' && parts[4] && method === 'POST') {
          const input = z.object({ status: z.enum(['open', 'done', 'cancelled']) }).strict().parse(await json(request))
          send(response, 200, changeTodo(state, session, z.string().regex(/^[a-f0-9]{64}$/).parse(parts[4]), '', input)); return
        }
        if (parts[3] === 'reminders' && parts[4] && method === 'POST') {
          const input = z.object({ status: z.enum(['cancelled', 'done']).optional(), text: z.string().trim().min(1).max(500).optional(),
            at: z.string().datetime({ offset: true }).optional() }).strict()
            .refine(a => !!(a.status || a.text || a.at), 'Provide a change').refine(a => !(a.status && (a.text || a.at)), 'Change time/text or status').parse(await json(request))
          send(response, 200, editReminder(state, session, z.string().regex(/^[a-f0-9]{64}$/).parse(parts[4]), input)); return
        }
        if (parts[3] === 'live' && method === 'GET') {
          response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store',
            'x-accel-buffering': 'no', connection: 'keep-alive' })
          response.flushHeaders()
          const push = () => {
            // A slow/disconnected view never blocks task execution or accumulates output.
            if (response.writableLength > 1024 * 1024) { response.destroy(); return }
            response.write(`data: ${safe({ draft: service.live.read(session), log: service.live.readLog(session) })}\n\n`)
          }
          let pending: ReturnType<typeof setTimeout> | undefined
          const unsubscribe = service.live.subscribe(session, () => {
            if (!pending) pending = setTimeout(() => { pending = undefined; push() }, 80)
          })
          const heartbeat = setInterval(() => response.write(': keepalive\n\n'), 15000)
          response.on('close', () => { unsubscribe(); clearTimeout(pending); clearInterval(heartbeat) })
          push(); return
        }
        if (parts[3] === 'snapshot' && method === 'GET') {
          const cursor = z.coerce.number().int().nonnegative().parse(url.searchParams.get('after') ?? '0')
          const events = state.db.prepare('SELECT * FROM events WHERE session_id=? AND id>? ORDER BY id LIMIT 200').all(session, cursor)
          const resolutions = new Map<string, Record<string, unknown>>()
          if (state.db.prepare("SELECT name FROM sqlite_master WHERE name='runtime_records'").get()) {
            for (const record of state.db.prepare("SELECT r.body FROM runtime_records r JOIN tasks t ON t.id=r.task_id WHERE t.session_id=? AND r.kind='resolution' ORDER BY r.rowid").all(session)) {
              const body = JSON.parse(String(record.body)); resolutions.set(body.callId, body)
            }
          }
          send(response, 200, { session, messages: state.store.messageRows(session).filter(row => ['user', 'assistant'].includes(row.role))
            .map(row => ({ id: row.id, taskId: row.task_id, role: row.role, content: row.content })),
            tasks: state.db.prepare('SELECT id,status,created_at FROM tasks WHERE session_id=? ORDER BY rowid').all(session),
            activityEvents: activityEvents(state, session),
            reminders: listReminders(state, session),
            todos: listTodos(state, session, true), calendarRequests: calendarRequests(state, session),
            requests: state.requests(session), events: events.map(row => ({ ...row, data: JSON.parse(String(row.data)) })),
            toolCalls: state.db.prepare(`SELECT c.* FROM calls c JOIN tasks t ON t.id=c.task_id
              WHERE t.session_id=? AND c.kind='tool' ORDER BY c.rowid`).all(session)
              .map(row => ({ id: row.id, taskId: row.task_id, name: row.name, status: row.status, args: JSON.parse(String(row.args)),
                result: row.result ? JSON.parse(String(row.result)) : null, resolution: resolutions.get(String(row.id)) ?? null })),
            cursor: events.length ? events.at(-1)!.id : cursor,
            deliveries: state.db.prepare('SELECT id,name,bytes,sha256,status FROM service_deliveries WHERE session=? ORDER BY rowid DESC').all(session),
            schedules: state.db.prepare('SELECT id,prompt,due,interval_ms,enabled FROM service_schedules WHERE session=?').all(session) }); return
        }
        if (parts[3] === 'messages' && method === 'POST') {
          const input = Message.parse(await json(request))
          if (input.mode === 'message' && !input.prompt.trim()) throw new Error('Message must not be blank')
          if (input.mode === 'resume' && !state.request(input.id)) {
            const previous = state.store.latestTask(session)
            if (!previous || !['interrupted', 'stopped', 'failed', 'blocked'].includes(previous.status)) throw new Error('No task available to resume')
          }
          const row = state.submit(input.id, session, input.prompt, input.mode)
          send(response, 202, row); service.tick(); return
        }
        if (parts[3] === 'uploads' && method === 'POST') {
          const id = Id.parse(parts[4]), name = decodeURIComponent(String(request.headers['x-file-name'] ?? 'file'))
          if (name !== path.basename(name) || /[\\/\x00-\x1f]/.test(name) || name.length > 120 || !name || ['.', '..'].includes(name)) throw new Error('Invalid upload filename')
          const data = await body(request, 50 * 1024 * 1024), relative = `${id}-${name}`, file = path.join(cwd, relative)
          try { await writeFile(file, data, { flag: 'wx', mode: 0o600 }) }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
            const existing = await sessionFile(cwd, relative)
            if ((await fileProof(existing)).sha256 !== createHash('sha256').update(data).digest('hex')) throw new Error('Upload ID content conflict')
          }
          send(response, 200, { path: relative, bytes: data.length }); return
        }
        if (parts[3] === 'schedules' && method === 'POST') {
          const input = Schedule.parse(await json(request)), digest = createHash('sha256').update(JSON.stringify({ session, ...input })).digest('hex')
          const old = state.db.prepare('SELECT digest FROM service_schedules WHERE id=?').get(input.id)
          if (old && old.digest !== digest) throw new Error('Schedule ID content conflict')
          if (!old) state.db.prepare('INSERT INTO service_schedules(id,digest,session,prompt,due,interval_ms) VALUES(?,?,?,?,?,?)')
            .run(input.id, digest, session, input.prompt, input.due, input.intervalMs)
          send(response, 200, { id: input.id }); service.tick(); return
        }
        if (parts[3] === 'schedules' && parts[4] && method === 'DELETE') {
          state.db.prepare('UPDATE service_schedules SET enabled=0 WHERE id=? AND session=?').run(Id.parse(parts[4]), session)
          send(response, 200, { ok: true }); return
        }
        if (parts[3] === 'deliveries' && parts[4]) {
          const id = z.string().regex(/^[a-f0-9]{64}$/).parse(parts[4])
          const delivery = state.db.prepare('SELECT * FROM service_deliveries WHERE id=? AND session=?').get(id, session)
          if (!delivery) throw new Error('Delivery not found')
          if (method === 'POST') {
            const input = z.object({ decision: z.enum(['approved', 'denied']) }).strict().parse(await json(request))
            if (delivery.status !== 'pending' && delivery.status !== input.decision) throw new Error('Delivery already decided')
            if (input.decision === 'approved') {
              const file = await sessionFile(path.join(state.root, 'deliveries'), String(delivery.file))
              if ((await fileProof(file)).sha256 !== delivery.sha256) throw new Error('File changed; a new delivery approval is required')
            }
            state.db.prepare("UPDATE service_deliveries SET status=? WHERE id=? AND status='pending'").run(input.decision, id)
            if (state.db.prepare('SELECT status FROM service_deliveries WHERE id=?').get(id)!.status !== input.decision) throw new Error('Delivery was decided concurrently; refresh its current state')
            send(response, 200, { status: input.decision }); return
          }
          if (method === 'GET') {
            if (delivery.status !== 'approved') { send(response, 403, { error: 'Approve this exact file before download' }); return }
            const file = await sessionFile(path.join(state.root, 'deliveries'), String(delivery.file))
            if ((await fileProof(file)).sha256 !== delivery.sha256) throw new Error('Approved file changed; propose a new delivery')
            const size = (await stat(file)).size
            response.writeHead(200, { 'content-type': mime(file), 'content-length': size, 'cache-control': 'no-store',
              'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(String(delivery.name))}` })
            createReadStream(file).on('error', () => response.destroy()).pipe(response); return
          }
        }
      }
      send(response, 404, { error: 'Not found' })
    } catch (error) {
      send(response, 400, { error: error instanceof Error ? error.message : 'Request failed' })
    }
  })
}
