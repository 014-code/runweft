import path from 'node:path'
import type { Action, Tool, ToolResult } from '../contracts.ts'
import { errorText, ToolPreconditionError } from '../contracts.ts'
import type { Store } from '../storage.ts'
import { Ledger, type Binding } from './ledger.ts'
import type { Registry } from '../tools/registry.ts'
import { registerArtifacts } from './artifacts.ts'

export async function executeAction(options: { store: Store; ledger: Ledger; registry: Registry; task: string; session: string; cwd: string;
  action: Extract<Action, { type: 'tool' }>; args: unknown; tool: Tool; binding: Binding; signal: AbortSignal;
  emit(type: string, data: Record<string, unknown>, durable?: boolean): void; feedback(type: string, text: string): void }) {
  const { store, ledger, action, tool, task, session, binding, signal, registry } = options
  const { callId, actionId } = store.transaction(() => {
    const actionId = ledger.adopt(binding, action, registry.catalog())
    store.message(session, task, { role: 'assistant', content: JSON.stringify(action) })
    const callId = store.beginCall(task, 'tool', action.name, options.args)
    ledger.append(task, 'attempt', { callId, actionId, effect: tool.effect, binding, args: options.args })
    return { callId, actionId }
  })
  options.emit('tool.started', { callId, actionId, name: action.name, commentary: action.commentary ?? '' })
  let result: ToolResult
  try { result = await tool.execute(options.args, { cwd: options.cwd, signal, sessionId: session, taskId: task, callId, logDirectory: path.join(store.root, 'logs', task) }) }
  catch (error) { result = error instanceof ToolPreconditionError
    ? { ok: false, unknown: false, executionEnded: true, output: { error: errorText(error), dispatched: false } }
    : { ok: false, unknown: tool.effect !== 'read', output: { error: errorText(error) } } }
  const observation = store.transaction(() => {
    store.endCall(callId, result.unknown && !result.unresolvedCallId ? 'unknown' : result.ok ? 'succeeded' : 'failed', result)
    if (result.unresolvedCallId) {
      const original = store.db.prepare('SELECT c.id FROM calls c JOIN tasks t ON t.id=c.task_id WHERE c.id=? AND t.session_id=?').get(result.unresolvedCallId, session)
      if (!original) throw new Error('Executor returned an invalid original operation reference')
      ledger.append(task, 'unresolved_effect', { callId: result.unresolvedCallId, observedBy: callId })
    }
    const observation = ledger.observation(task, callId, actionId, action.name, options.args, result)
    if (!result.ok) ledger.append(task, 'failure', { category: result.unknown ? 'effect_unknown' : 'execution_failed', callId,
      observationRef: `record:${observation.id}`, partialArtifacts: result.artifacts ?? [], retry: result.unknown ? 'inspect_original' : 'correct_input' })
    store.message(session, task, { role: 'system', content: JSON.stringify({ type: 'observation', ref: `record:${observation.id}`, callId, name: action.name, ...result }) })
    return observation
  })
  if (result.artifacts?.length) {
    try { await registerArtifacts(ledger, task, callId, observation.id, result.artifacts, options.cwd) }
    catch (error) { options.feedback('artifact.rejected', `Original receipt preserved; artifact registration failed: ${errorText(error)}`) }
  }
  options.emit('tool.finished', { callId, observationRef: `record:${observation.id}`, name: action.name, ...result })
  if (observation.repeated) options.feedback('progress.reminder', 'This observation repeats known facts. Reuse results and resolve the actual remaining requirement. This reminder does not force a task stop.')
  return result
}
