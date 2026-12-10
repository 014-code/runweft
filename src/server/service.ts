import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { Agent } from '../core/agent.ts'
import { redact, type Config } from '../config.ts'
import type { Provider } from '../contracts.ts'
import { ServiceState, type RequestRow } from './state.ts'
import { cloudAgent } from './host.ts'
import { proposeDelivery } from './deliveries.ts'
import { LiveOutput } from './live.ts'
import { fireReminders } from './reminders.ts'
import { SpeechTranscriber } from './speech.ts'
import { PushNotifications } from './push.ts'

export class PersonalService {
  readonly state: ServiceState
  readonly speech: SpeechTranscriber
  readonly push: PushNotifications
  readonly live = new LiveOutput()
  readonly secrets: string[]
  private active?: { row: RequestRow; controller: AbortController; agent: Agent }
  private pumping?: Promise<void>
  private closing = false
  private timer?: ReturnType<typeof setInterval>
  readonly options: { root: string; config: Config; image: string; provider?: Provider }
  constructor(options: PersonalService['options']) {
    this.options = options
    this.state = new ServiceState(options.root)
    this.push = new PushNotifications(this.state)
    this.speech = new SpeechTranscriber(options.root, options.image)
    const secrets = this.secrets = [options.config.apiKey ?? '', options.config.embedding.apiKey ?? '',
      ...options.config.mediaRoutes.map(route => route.apiKey ?? ''),
      ...Object.values(options.config.mcpServers).flatMap(server => 'url' in server ? Object.values(server.headers ?? {}) : Object.values(server.env ?? {}))]
    this.state.store.encode = value => redact(JSON.stringify(value), secrets)
    const store = this.state.store, safe = <T>(value: T): T => JSON.parse(redact(JSON.stringify(value), secrets))
    const originalMessage = store.message.bind(store), originalEnd = store.endCall.bind(store), originalEvent = store.event.bind(store), originalBegin = store.beginCall.bind(store)
    store.message = (session, task, message) => originalMessage(session, task, safe(message))
    store.endCall = (id, status, result) => originalEnd(id, status, safe(result))
    store.event = event => originalEvent(safe(event))
    store.beginCall = (task, kind, name, args) => originalBegin(task, kind, name, safe(args))
  }
  async start() {
    for (const row of this.state.db.prepare("SELECT * FROM service_requests WHERE status='running'").all() as RequestRow[]) {
      // Admission may have committed before a task was created; that input is safe to start.
      if (!row.task) { this.state.set(row.id, 'queued'); continue }
      this.state.store.recover(row.session)
      const task = this.state.store.latestTask(row.session)
      if (task?.id !== row.task) { this.state.set(row.id, 'blocked', 'Original task identity changed'); continue }
      if (['completed', 'waiting', 'stopped', 'blocked', 'failed'].includes(task.status)) {
        this.state.set(row.id, task.status, task.status === 'completed' ? await this.deliveries(row.session, task.id) : null)
      } else {
        const last = this.state.db.prepare("SELECT type FROM events WHERE task_id=? AND type LIKE 'task.%' ORDER BY id DESC LIMIT 1").get(task.id)
        if (last?.type !== 'task.interrupted') this.state.store.event({ sessionId: row.session, taskId: task.id,
          type: 'task.interrupted', time: new Date().toISOString(), data: { text: '服务重启，正在核对并恢复原任务' } })
        const input = this.state.db.prepare("SELECT id FROM messages WHERE task_id=? AND role='user' LIMIT 1").get(task.id)
        const calls = this.state.db.prepare('SELECT id FROM calls WHERE task_id=? LIMIT 1').get(task.id)
        if (!input && calls) { this.state.set(row.id, 'blocked', 'Original task input is missing; inspect state before resuming'); continue }
        // Task creation and first input are separate core transactions. If the
        // process died between them, restore the admitted input to that same task.
        this.state.db.prepare("UPDATE service_requests SET status='queued',mode=? WHERE id=?").run(input ? 'resume' : 'message', row.id)
      }
    }
    this.tick()
    this.timer = setInterval(() => { try { this.tick() } catch (error) { console.error('Runweft scheduler:', String(error)) } }, 1000)
  }
  async session(id: string, title: string) {
    const existing = this.state.db.prepare('SELECT id FROM sessions WHERE id=?').get(id)
    if (!existing) {
      const cwd = path.join(this.state.root, 'workspaces', id)
      await mkdir(cwd, { recursive: true })
      this.state.store.transaction(() => {
        this.state.db.prepare('INSERT OR IGNORE INTO sessions VALUES(?,?,?)').run(id, cwd, new Date().toISOString())
        this.state.db.prepare('INSERT OR IGNORE INTO session_names VALUES(?,?)').run(id, title)
      })
    }
    return this.state.store.session(id)
  }
  tick() {
    if (this.closing) return
    const now = Date.now()
    void this.push.tick()
    fireReminders(this.state, now)
    for (const row of this.state.db.prepare('SELECT * FROM service_schedules WHERE enabled=1 AND due<=?').all(now)) {
      this.state.store.transaction(() => {
        const id = createHash('sha256').update(`${row.id}:${row.due}`).digest('hex')
        this.state.submit(id, String(row.session), String(row.prompt), 'scheduled')
        if (row.interval_ms) this.state.db.prepare('UPDATE service_schedules SET due=? WHERE id=?').run(now + Number(row.interval_ms), String(row.id))
        else this.state.db.prepare('UPDATE service_schedules SET enabled=0 WHERE id=?').run(String(row.id))
      })
    }
    if (!this.pumping) {
      this.pumping = this.pump().finally(() => { this.pumping = undefined })
      // Startup/timer failures are observable and must not create an unhandled rejection.
      void this.pumping.catch(error => console.error('Runweft queue:', error instanceof Error ? error.message : 'failed'))
    }
  }
  private async pump() {
    while (!this.closing) {
      const row = this.state.next()
      if (!row) return
      const controller = new AbortController()
      const agent = cloudAgent(this.state, this.options.config, row.session, this.options.image, event => {
        this.live.accept(event)
        if (event.type === 'task.started') this.state.db.prepare('UPDATE service_requests SET task=? WHERE id=?').run(event.taskId!, row.id)
      }, this.options.provider, task => { this.state.db.prepare('UPDATE service_requests SET task=? WHERE id=?').run(task.id, row.id) })
      this.active = { row, controller, agent }
      this.state.set(row.id, 'running')
      try {
        await agent.prepare(controller.signal)
        const resume = row.mode === 'resume', previous = this.state.store.latestTask(row.session)
        const taskPrompt = row.mode === 'scheduled' ? `${row.prompt}\nThis is a scheduled occurrence. Deliver results in this session.` : row.prompt
        // A newly admitted resume can carry a human clarification. Startup
        // recovery already has a bound task and must not append its old prompt.
        const input = resume ? (row.task ? undefined : row.prompt.trim() || undefined) : taskPrompt
        await agent.run(row.session, input, controller.signal, resume,
          { noMemory: !this.options.config.memory, newTask: row.mode === 'scheduled', recover: resume && this.state.store.unknown(row.session).length > 0 })
        const task = this.state.store.latestTask(row.session)
        if (resume && previous?.id !== task?.id) throw new Error('Recovery replaced original task')
        this.state.set(row.id, task?.status ?? 'failed', task?.status === 'completed' ? await this.deliveries(row.session, task.id) : null)
        await agent.flushMemory(controller.signal)
      } catch (error) {
        if (!this.closing) this.state.set(row.id, controller.signal.aborted ? 'stopped' : 'failed', String(error))
      } finally {
        // Agent.close stops desktop jobs, not the detached Docker executor.
        await agent.close()
        this.active = undefined
      }
    }
  }
  private async deliveries(session: string, task: string) {
    try {
      const event = this.state.db.prepare("SELECT data FROM events WHERE task_id=? AND type='task.completed' ORDER BY id DESC LIMIT 1").get(task)
      if (!event) throw new Error('Completed task has no delivery receipt')
      for (const file of JSON.parse(String(event.data)).artifacts ?? []) {
        if (typeof file.sha256 !== 'string' || typeof file.bytes !== 'number') throw new Error('Completed artifact has no file proof')
        await proposeDelivery(this.state, session, String(file.path), { sha256: file.sha256, bytes: file.bytes })
      }
      return null
    } catch (error) { return `Task completed; delivery snapshot needs attention: ${String(error)}` }
  }
  stop(id: string) {
    const row = this.state.request(id)
    if (!row) throw new Error('Request not found')
    if (this.active?.row.id === id) this.active.controller.abort(new Error('Stopped by user'))
    else if (row.status === 'queued') this.state.set(id, 'stopped')
    return this.state.request(id)!
  }
  async close() {
    if (this.closing) return
    this.closing = true
    clearInterval(this.timer)
    // Graceful service termination interrupts model I/O but is NOT a human stop.
    // Persist the original task as interrupted; Docker's independent lifetime survives.
    const running = this.active
    running?.controller.abort(new Error('Service shutting down'))
    try { await this.pumping } catch { /* queue error is logged; release ownership below */ }
    if (running && running.controller.signal.reason?.message === 'Service shutting down') {
      const row = this.state.request(running.row.id)
      if (row?.task) {
        const task = this.state.store.latestTask(row.session)
        if (task?.status === 'stopped') {
          this.state.store.setStatus(row.task, 'interrupted')
          this.state.store.event({ sessionId: row.session, taskId: row.task, type: 'task.interrupted',
            time: new Date().toISOString(), data: { text: '服务已停止，任务将在服务恢复后核对继续' } })
          this.state.set(row.id, 'running')
        }
      }
    }
    await this.push.close()
    this.state.close()
  }
}
