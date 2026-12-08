import { randomUUID, createHash } from 'node:crypto'
import type { Store } from '../storage.ts'
import type { Action, ToolResult } from '../contracts.ts'
import { GoalSchema, type Goal } from './goal-schema.ts'
export type RuntimeState = { task_id: string; input_revision: number; goal_revision: number; revision: number; goal: string; active_ms: number }
export type RecordEntry = { sequence: number; id: string; task_id: string; kind: string; body: string; created_at: string }
export type Binding = { taskId: string; inputRevision: number; goalRevision: number; revision: number; contextId: string; catalogDigest: string }
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export class Ledger {
  constructor(readonlyStore: Store) { this.store = readonlyStore
    this.store.db.exec(`CREATE TABLE IF NOT EXISTS runtime_state(task_id TEXT PRIMARY KEY REFERENCES tasks(id),input_revision INTEGER NOT NULL,goal_revision INTEGER NOT NULL,revision INTEGER NOT NULL,goal TEXT NOT NULL,active_ms INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS runtime_records(sequence INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,task_id TEXT NOT NULL REFERENCES tasks(id),kind TEXT NOT NULL,body TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS runtime_record_task ON runtime_records(task_id,kind,sequence);`)
  }
  readonly store: Store
  state(task: string): RuntimeState {
    const row = this.store.db.prepare('SELECT * FROM runtime_state WHERE task_id=?').get(task)
    if (!row) throw new Error('Runtime task state is missing')
    return row as unknown as RuntimeState
  }
  initialize(task: string, prompt: string) {
    const existing = this.store.db.prepare('SELECT task_id FROM runtime_state WHERE task_id=?').get(task)
    if (!existing) {
      const goal: Goal = { description: prompt, constraints: [prompt], criteria: [{ id: 'user-request', description: prompt }], sources: [{ ref: `task:${task}`, quote: prompt }], fileRequirements: [] }
      this.store.db.prepare('INSERT INTO runtime_state VALUES(?,?,?,?,?,0)').run(task, 1, 1, 1, JSON.stringify(goal))
      this.append(task, 'goal', { revision: 1, goal, origin: 'user' })
    }
    return this.state(task)
  }
  append(task: string, kind: string, body: unknown) {
    const id = randomUUID()
    this.store.db.prepare('INSERT INTO runtime_records(id,task_id,kind,body,created_at) VALUES(?,?,?,?,?)')
      .run(id, task, kind, this.store.encode(body), new Date().toISOString())
    return id
  }
  records(task: string, kind?: string): RecordEntry[] {
    return (kind ? this.store.db.prepare('SELECT * FROM runtime_records WHERE task_id=? AND kind=? ORDER BY sequence').all(task, kind)
      : this.store.db.prepare('SELECT * FROM runtime_records WHERE task_id=? ORDER BY sequence').all(task)) as unknown as RecordEntry[]
  }
  sessionRecords(session: string, kind: string): RecordEntry[] {
    return this.store.db.prepare('SELECT r.* FROM runtime_records r JOIN tasks t ON t.id=r.task_id WHERE t.session_id=? AND r.kind=? ORDER BY r.sequence').all(session, kind) as unknown as RecordEntry[]
  }
  bump(task: string) { this.store.db.prepare('UPDATE runtime_state SET revision=revision+1 WHERE task_id=?').run(task) }
  supplement(task: string, text: string) {
    const current = this.state(task), goal = JSON.parse(current.goal) as Goal
    goal.constraints.push(text)
    this.store.db.prepare('UPDATE runtime_state SET input_revision=input_revision+1,revision=revision+1,goal=? WHERE task_id=?').run(this.store.encode(goal), task)
    this.append(task, 'input', { text, inputRevision: current.input_revision + 1 })
  }
  updateGoal(task: string, raw: unknown, session: string) {
    const goal = GoalSchema.parse(raw)
    if (new Set(goal.criteria.map(c => c.id)).size !== goal.criteria.length) throw new Error('Duplicate goal criterion IDs')
    for (const source of goal.sources) {
      const text = this.source(session, source.ref)
      if (!text.user || !text.text.includes(source.quote)) throw new Error('Goal sources must quote actual user input exactly')
    }
    const previous = this.state(task), original = JSON.parse(previous.goal) as Goal
    // Clarification can refine criteria, never silently erase the actual user constraints.
    goal.constraints = [...new Set([...original.constraints, ...goal.constraints])]
    this.store.db.prepare('UPDATE runtime_state SET goal_revision=goal_revision+1,revision=revision+1,goal=? WHERE task_id=?').run(this.store.encode(goal), task)
    this.append(task, 'goal', { revision: previous.goal_revision + 1, goal, origin: 'model' })
  }
  snapshot(task: string, context: unknown, catalog: unknown): Binding {
    const state = this.state(task)
    const binding = { taskId: task, inputRevision: state.input_revision, goalRevision: state.goal_revision, revision: state.revision,
      contextId: randomUUID(), catalogDigest: digest(catalog) }
    this.append(task, 'context', { binding, digest: digest(context), toolCatalog: catalog })
    return binding
  }
  assertCurrent(binding: Binding, catalog: unknown) {
    const state = this.state(binding.taskId)
    const task = this.store.db.prepare('SELECT status FROM tasks WHERE id=?').get(binding.taskId)
    if (task?.status !== 'running') throw new Error('Candidate is stale: task is no longer running')
    if (state.revision !== binding.revision || state.input_revision !== binding.inputRevision || state.goal_revision !== binding.goalRevision || digest(catalog) !== binding.catalogDigest)
      throw new Error('Candidate is stale: input, goal, task or tool catalog changed; prepare a fresh decision')
  }
  adopt(binding: Binding, action: Action, catalog: unknown) {
    this.assertCurrent(binding, catalog)
    const id = this.append(binding.taskId, 'action', { binding, action })
    this.bump(binding.taskId)
    return id
  }
  observation(task: string, callId: string, actionId: string, name: string, args: unknown, result: ToolResult) {
    const id = this.append(task, 'observation', { callId, actionId, name, args, ...result })
    this.bump(task)
    const semantic: unknown = result.output && typeof result.output === 'object' ? { ...result.output as Record<string, unknown> } : result.output
    if (semantic && typeof semantic === 'object') { delete (semantic as Record<string, unknown>).stdoutPath; delete (semantic as Record<string, unknown>).stderrPath }
    const fingerprint = digest({ name, args, output: semantic, artifacts: result.artifacts, ok: result.ok, unknown: result.unknown })
    const old = this.records(task, 'progress').some(row => JSON.parse(row.body).fingerprint === fingerprint)
    const pending = result.output && typeof result.output === 'object' && ['running', 'starting'].includes(String((result.output as Record<string, unknown>).status))
    this.append(task, 'progress', { observationId: id, fingerprint, fresh: !old && !pending, pending: !!pending, verifiedCompletion: false })
    return { id, repeated: old }
  }
  source(session: string, ref: string): { text: string; user: boolean; taskId: string } {
    const [kind, id] = [ref.slice(0, ref.indexOf(':')), ref.slice(ref.indexOf(':') + 1)]
    if (kind === 'message') {
      const row = this.store.db.prepare('SELECT m.* FROM messages m WHERE m.id=? AND m.session_id=?').get(id, session)
      if (row) return { text: String(row.content), user: row.role === 'user', taskId: String(row.task_id) }
    }
    if (kind === 'task') {
      const row = this.store.db.prepare('SELECT * FROM tasks WHERE id=? AND session_id=?').get(id, session)
      if (row) return { text: String(row.prompt), user: true, taskId: String(row.id) }
    }
    if (kind === 'record') {
      const row = this.store.db.prepare('SELECT r.* FROM runtime_records r JOIN tasks t ON t.id=r.task_id WHERE r.id=? AND t.session_id=?').get(id, session)
      if (row) return { text: String(row.body), user: false, taskId: String(row.task_id) }
    }
    if (kind === 'call') {
      const row = this.store.db.prepare('SELECT c.* FROM calls c JOIN tasks t ON t.id=c.task_id WHERE c.id=? AND t.session_id=?').get(id, session)
      if (row) return { text: JSON.stringify({ name: row.name, args: JSON.parse(String(row.args)), status: row.status, result: row.result ? JSON.parse(String(row.result)) : null }), user: false, taskId: String(row.task_id) }
    }
    throw new Error('Unknown or cross-session source reference')
  }
  addTime(task: string, ms: number) { this.store.db.prepare('UPDATE runtime_state SET active_ms=active_ms+? WHERE task_id=?').run(ms, task) }
}
