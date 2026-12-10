import type { Snapshot, RuntimeEvent, ToolCall, ChatMessage } from './api'

export function conversationRounds(snapshot: Snapshot) {
  const rounds: { id: string; messages: ChatMessage[]; calls: ToolCall[]; events: RuntimeEvent[]; status?: string }[] = []
  const ids = new Set([...snapshot.messages.map(m => m.taskId), ...snapshot.tasks?.map(t => t.id) ?? []].filter(Boolean))
  for (const id of ids) {
    rounds.push({ id: id!, messages: snapshot.messages.filter(m => m.taskId === id),
      calls: (snapshot.toolCalls ?? []).filter(c => c.taskId === id),
      events: (snapshot.activityEvents ?? []).filter(e => e.taskId === id), status: snapshot.tasks?.find(t => t.id === id)?.status })
  }
  const unbound = snapshot.messages.filter(m => !m.taskId)
  if (unbound.length) rounds.unshift({ id: 'unbound', messages: unbound, calls: [], events: [] })
  return rounds
}

export function activityLabel(event: RuntimeEvent) {
  if (event.type === 'context.compacted') return '已压缩历史上下文'
  if (event.type === 'context.summary_rejected') return '上下文摘要未通过校验'
  if (event.type.startsWith('context.')) return '正在整理上下文'
  if (event.type === 'model.recovering') return '正在修正模型输出'
  if (event.type === 'operation.resolved') return '已核对原操作结果'
  if (event.type === 'recovery.rejected') return '恢复校验未通过'
  const phase = ({ history_summary: '压缩历史上下文', user_facts: '整理用户约束', verification: '校验交付结果',
    effect_review: '核对操作结果', directive_review: '核对任务指令', memory_sdk_chat: '处理长期记忆', memory_sdk_embedding: '检索长期记忆' } as Record<string, string>)[String(event.data.purpose)]
  return phase ? `${event.type === 'model.started' ? '正在' : '已结束：'}${phase}` : event.type
}
export function toolLabel(call: ToolCall) {
  const command = call.args.program ? [call.args.program, ...(Array.isArray(call.args.args) ? call.args.args : [])].join(' ') : call.name
  const prefix = call.resolution ? '已核对' : ['running', 'pending'].includes(call.status) ? '正在运行' : call.status === 'succeeded' ? '已运行' : call.status === 'unknown' ? '结果待核对' : '执行失败'
  return `${prefix} ${command}`
}

export function activityHistory(calls: ToolCall[], events: RuntimeEvent[]) {
  const referenced = new Set(events.filter(e => e.type === 'tool.started').map(e => e.data.callId))
  const rows: ({ call: ToolCall; event?: never } | { event: RuntimeEvent; call?: never })[] = calls.filter(c => !referenced.has(c.id)).map(call => ({ call }))
  for (const event of events) {
    if (event.type === 'tool.started') {
      const call = calls.find(c => c.id === event.data.callId)
      if (call) rows.push({ call })
    } else if (event.type !== 'tool.finished') rows.push({ event })
  }
  return rows
}
