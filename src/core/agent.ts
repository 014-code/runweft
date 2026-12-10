import { ActionSchema, errorText, type Event, type Message, type Provider, type MediaReference } from '../contracts.ts'
import { z } from 'zod'
import { Store, type Task } from '../storage.ts'
import { Registry } from '../tools/registry.ts'
import { SYSTEM_PROMPT } from './prompt.ts'
import { Ledger } from './ledger.ts'
import { modelCall } from './model-call.ts'
import { historyContext } from './history.ts'
import { verifyDelivery } from './verification.ts'
import { admitRecoveryTool, reconcile } from './recovery.ts'
import { registerRuntimeTools } from '../tools/runtime.ts'
import { executeAction } from './tool-dispatch.ts'
import { registerJobs } from '../tools/jobs.ts'
import { classifyFailure } from './failures.ts'
import { activeDirectives, applyDirective } from './directives.ts'
import { MemoryStore, declinesMemory } from '../memory.ts'
import { registerMemory } from '../tools/memory.ts'

export class Agent {
  readonly options: { store: Store; provider: Provider; registry: Registry; contextBytes?: number; memory?: boolean; emit?(event: Event): void; onTaskSelected?(task: Task): void }
  readonly ledger: Ledger
  readonly jobs: ReturnType<typeof registerJobs>
  readonly ownedTasks = new Set<string>()
  readonly memory: MemoryStore
  constructor(options: Agent['options']) {
    this.options = options; this.ledger = new Ledger(options.store)
    if (!options.registry.tools.has('history_read')) registerRuntimeTools(options.registry, options.store, this.ledger)
    this.jobs = registerJobs(options.registry, options.store, this.ledger)
    this.memory = new MemoryStore(options.store)
    if (options.memory !== false && !options.registry.tools.has('memory_recall')) registerMemory(options.registry, this.memory, this.ledger)
  }
  // Trusted human/API input may arrive during model I/O. It invalidates any
  // candidate prepared before that revision; it never rewrites an old intent.
  supplement(session: string, text: string) {
    if (!text.trim()) throw new Error('Supplement must not be blank')
    const { store } = this.options, task = store.latestTask(session)
    if (!task || ['completed', 'failed'].includes(task.status)) throw new Error('No active task to supplement')
    store.transaction(() => {
      this.ledger.initialize(task.id, task.prompt)
      store.message(session, task.id, { role: 'user', content: text })
      this.ledger.supplement(task.id, text)
      if (declinesMemory(text)) this.ledger.append(task.id, 'memory_policy', { disabled: true, source: 'human_supplement' })
    })
  }
  async run(sessionId: string, prompt: string | undefined, signal: AbortSignal, continuePrevious = false,
    mode: { newTask?: boolean; recover?: boolean; attachments?: MediaReference[]; noMemory?: boolean } = {}) {
    const { store, registry, provider } = this.options, ledger = this.ledger
    const release = store.acquire(sessionId)
    let task: Task | undefined, activeStart = 0
    const send = (type: string, data: Record<string, unknown>, durable = true) => {
      const event: Event = { type, sessionId, taskId: task?.id, time: new Date().toISOString(), data }
      if (durable) store.event(event)
      try { this.options.emit?.(event) } catch { /* view cannot roll back persisted work */ }
    }
    const feedback = (type: string, text: string) => {
      store.message(sessionId, task!.id, { role: 'system', content: JSON.stringify({ type: 'runtime_feedback', text }) })
      ledger.append(task!.id, 'feedback', { type, text }); send(type, { reason: text })
    }
    try {
      store.recover(sessionId)
      await this.jobs.refreshSession(sessionId)
      const cwd = store.session(sessionId).cwd, previous = store.latestTask(sessionId)
      if (continuePrevious || mode.recover) {
        if (!previous || !['interrupted', 'stopped', 'failed', 'blocked'].includes(previous.status)) throw new Error('No interrupted/stopped/failed task to continue')
        if (store.unknown(sessionId).length && !mode.recover) throw new Error('An operation has unknown effects. Use --recover for readback/reconciliation; it will not be replayed.')
        task = previous
      } else if (previous && !mode.newTask && ['waiting', 'interrupted', 'stopped', 'blocked'].includes(previous.status) && prompt?.trim()) task = previous
      else {
        if (!prompt?.trim()) throw new Error('A non-empty task is required')
        task = store.transaction(() => {
          const created = store.task(sessionId, prompt!)
          ledger.initialize(created.id, created.prompt)
          this.options.onTaskSelected?.(created)
          return created
        })
      }
      ledger.initialize(task.id, task.prompt)
      if (mode.noMemory || this.options.memory === false || declinesMemory(prompt ?? '')) ledger.append(task.id, 'memory_policy', { disabled: true })
      this.ownedTasks.add(task.id)
      store.transaction(() => {
        this.options.onTaskSelected?.(task!)
        if (prompt?.trim()) {
          store.message(sessionId, task!.id, { role: 'user', content: prompt, media: mode.attachments })
          if (task!.id === previous?.id) ledger.supplement(task!.id, prompt)
        }
        store.setStatus(task!.id, 'running')
      })
      activeStart = Date.now()
      send('task.started', { cwd, continued: task.id === previous?.id, recovery: !!mode.recover })
      const maxBytes = Math.min(this.options.contextBytes ?? 180000, provider.inputBudgetBytes ?? Infinity)
      const common = { store, ledger, provider, session: sessionId, task: task.id, cwd, maxBytes, signal, emit: send,
        canRead: (text: string) => registry.policy?.canReadRecord(text) !== false }
      while (true) {
        signal.throwIfAborted()
        await registry.refresh()
        const system: Message = { role: 'system', content: `${SYSTEM_PROMPT}\nDecision JSON Schema: ${JSON.stringify(z.toJSONSchema(ActionSchema))}\nHost: ${process.platform}; cwd: ${cwd}; date: ${new Date().toISOString().slice(0, 10)}\nTool catalog: ${JSON.stringify(registry.catalog())}` }
        const state = ledger.state(task.id), unknown = store.unknown(sessionId)
        const runtime = { taskId: task.id, inputRevision: state.input_revision, goalRevision: state.goal_revision,
          goal: JSON.parse(state.goal), activeDirectives: activeDirectives(ledger, sessionId), unresolved: unknown,
          recentObservations: ledger.records(task.id, 'observation').slice(-12).map(row => {
            const body = JSON.parse(row.body)
            return { ref: `record:${row.id}`, callId: body.callId, name: body.name, ok: body.ok, unknown: body.unknown,
              bytes: Buffer.byteLength(row.body), readback: 'history_read' }
          }),
          artifacts: ledger.sessionRecords(sessionId, 'artifact').map(row => ({ ref: `record:${row.id}`, ...JSON.parse(row.body) })),
          adapterHints: registry.contextHints?.(task.id, sessionId) }
        const messages = await historyContext({ ...common, system, runtime })
        if (ledger.state(task.id).revision !== state.revision) continue
        let binding = ledger.snapshot(task.id, messages, registry.catalog())
        const text = await modelCall({ ...common, purpose: 'decision', messages })
        signal.throwIfAborted()
        await registry.refresh()
        let action
        try { action = ActionSchema.parse(JSON.parse(text)); ledger.assertCurrent(binding, registry.catalog()) }
        catch (error) { feedback('decision.rejected', errorText(error)); continue }
        if ('initialGoal' in action && action.initialGoal) {
          try {
            if (ledger.records(task.id, 'action').length || ledger.state(task.id).goal_revision !== 1) throw new Error('initialGoal is only valid on the first adopted candidate; use goal for a subsequent interpretation revision')
            store.transaction(() => {
              ledger.assertCurrent(binding, registry.catalog())
              ledger.updateGoal(task!.id, action.initialGoal, sessionId)
              ledger.append(task!.id, 'prepared_candidate', { originalBinding: binding, action })
            })
            binding = ledger.snapshot(task.id, messages, registry.catalog())
          } catch (error) { feedback('decision.rejected', errorText(error)); continue }
        }
        if (action.type === 'directive') {
          try { const id = await applyDirective({ ...common, binding, catalog: registry.catalog(), action }); send('directive.updated', { id }) }
          catch (error) { if (signal.aborted) throw error; feedback('decision.rejected', errorText(error)) }
          continue
        }
        if (action.type === 'goal') {
          try {
            store.transaction(() => { ledger.adopt(binding, action, registry.catalog()); ledger.updateGoal(task!.id, action.goal, sessionId) })
            send('goal.updated', { goalRevision: ledger.state(task.id).goal_revision })
          } catch (error) { feedback('decision.rejected', errorText(error)) }
          continue
        }
        if (action.type === 'reconcile') {
          try { await reconcile({ ...common, binding, catalog: registry.catalog() }, action); send('operation.resolved', { callId: action.callId, conclusion: action.conclusion }) }
          catch (error) { if (signal.aborted) throw error; feedback('recovery.rejected', errorText(error)) }
          continue
        }
        if (action.type === 'ask') {
          store.transaction(() => {
            ledger.adopt(binding, action, registry.catalog())
            store.message(sessionId, task!.id, { role: 'assistant', content: JSON.stringify(action) }); store.setStatus(task!.id, 'waiting')
          })
          send('task.waiting', { text: action.text }); return
        }
        if (action.type === 'answer') {
          try {
            for (const file of action.artifacts) registry.policy?.assertPath(file)
            await this.jobs.assertFinished(task.id)
            if (unknown.some(row => row.task_id === task!.id)) throw new Error('Current task has unresolved effects; reconcile or ask about the concrete blocker')
            const checked = await verifyDelivery({ ...common, action, binding })
            signal.throwIfAborted()
            await registry.refresh()
            ledger.assertCurrent(binding, registry.catalog())
            store.transaction(() => {
              ledger.adopt(binding, action, registry.catalog())
              store.message(sessionId, task!.id, { role: 'assistant', content: JSON.stringify(action) }); store.setStatus(task!.id, 'completed')
              if (this.options.memory !== false && !ledger.records(task!.id, 'memory_policy').some(row => JSON.parse(row.body).disabled)) {
                const candidates = (action.memoryCandidates ?? []).filter(candidate => {
                  try { const source = ledger.source(sessionId, candidate.ref)
                    return source.user && source.taskId === task!.id && source.text.includes(candidate.quote)
                  } catch { return false }
                })
                this.memory.enqueue(task!.id, sessionId, candidates)
              }
            })
            send('task.completed', { text: action.text, artifacts: checked.files, verified: checked.verified, unresolvedOperations: unknown.map(row => row.id) })
            return
          } catch (error) { if (signal.aborted) throw error; feedback('delivery.rejected', errorText(error)); continue }
        }
        let dispatching = false
        try {
          const tool = registry.get(action.name), args = tool.validate(action.args)
          registry.policy?.authorize(tool, args, { cwd, signal, logDirectory: '', sessionId, taskId: task.id })
          await tool.preflight?.(args, { cwd, signal, logDirectory: '', sessionId, taskId: task.id })
          await admitRecoveryTool(common, tool, action)
          await registry.refresh()
          ledger.assertCurrent(binding, registry.catalog()); signal.throwIfAborted()
          dispatching = true
          const result = await executeAction({ ...common, registry, action, args, tool, binding, feedback })
          if (result.unknown) {
            store.setStatus(task.id, signal.aborted ? 'stopped' : 'blocked')
            send(signal.aborted ? 'task.stopped' : 'task.blocked', { text: 'Original effects remain unknown. Use --recover for read-only inspection and evidence review; the operation is not replayed.' }); return
          }
        } catch (error) { if (signal.aborted || dispatching) throw error; feedback('decision.rejected', errorText(error)) }
      }
    } catch (error) {
      if (task && store.latestTask(sessionId)?.status === 'completed') throw error
      if (task) ledger.append(task.id, 'failure', classifyFailure(error, signal))
      if (task) store.setStatus(task.id, signal.aborted ? 'stopped' : 'failed')
      send(signal.aborted ? 'task.stopped' : 'task.failed', { text: signal.aborted ? 'Stopped by user. No operation was replayed.' : errorText(error) })
      if (!signal.aborted) throw error
    } finally {
      if (signal.aborted && task) await this.jobs.stopOwned(task.id)
      if (task && activeStart) ledger.addTime(task.id, Date.now() - activeStart)
      release()
    }
  }
  async close() { for (const task of this.ownedTasks) await this.jobs.stopOwned(task) }
}
