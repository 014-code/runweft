import { EventEmitter } from 'node:events'
import type { Event } from '../contracts.ts'

// Presentation-only model drafts. Committed facts remain in Store, never here.
export class LiveOutput {
  private bus = new EventEmitter()
  private drafts = new Map<string, { taskId?: string; text: string }>()
  private logs = new Map<string, { callId: string; text: string }>()
  read(session: string) { return this.drafts.get(session) ?? null }
  readLog(session: string) { return this.logs.get(session) ?? null }
  accept(event: Event) {
    const { sessionId, type, data } = event
    if (type === 'tool.log') this.logs.set(sessionId, { callId: String(data.callId), text: String(data.text).slice(-24000) })
    if (type === 'task.started') this.logs.delete(sessionId)
    if (type === 'model.started' && data.purpose === 'decision') this.drafts.set(sessionId, { taskId: event.taskId, text: '' })
    if (type === 'model.started' && data.purpose !== 'decision') this.drafts.delete(sessionId)
    if (type === 'model.delta' && data.purpose === 'decision') {
      const draft = this.drafts.get(sessionId)
      if (draft) draft.text += String(data.delta ?? '')
    }
    if (type === 'model.recovering' || type === 'tool.started' || type === 'decision.rejected' || type.startsWith('task.')) this.drafts.delete(sessionId)
    this.bus.emit(sessionId)
  }
  subscribe(session: string, listener: () => void) {
    this.bus.on(session, listener)
    return () => { this.bus.off(session, listener) }
  }
}
