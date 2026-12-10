import type { ServiceState } from './state.ts'

const phases = ['history_summary', 'user_facts', 'verification', 'effect_review', 'directive_review', 'memory_sdk_chat', 'memory_sdk_embedding']
export function activityEvents(state: ServiceState, session: string) {
  const rows = state.db.prepare(`SELECT id,task_id,type,time,data FROM events WHERE session_id=? AND
    (type LIKE 'context.%' OR type IN ('tool.started','tool.finished','operation.resolved','recovery.rejected','model.recovering')
    OR (type IN ('model.started','model.usage') AND json_extract(data,'$.purpose') IN (${phases.map(() => '?').join(',')})))
    ORDER BY id DESC LIMIT 240`).all(session, ...phases).reverse()
  return rows.map(row => {
    const original = JSON.parse(String(row.data)), data: Record<string, unknown> = {}
    // Full tool results remain in toolCalls; generated answers/model reasoning
    // never become activity text. This is a view of existing durable facts.
    for (const key of ['callId', 'name', 'purpose', 'sourceCount', 'summaryRef', 'inputTokens', 'outputTokens']) {
      if (original[key] !== undefined) data[key] = original[key]
    }
    if (original.reason) data.reason = String(original.reason).slice(0, 500)
    return { id: row.id, taskId: row.task_id, type: row.type, time: row.time, data }
  })
}

export const notificationTypes = ['task.completed', 'task.failed', 'task.blocked', 'task.interrupted', 'task.waiting', 'reminder.due', 'delivery.pending']
export function taskNotifications(state: ServiceState, after?: number) {
  const types = notificationTypes
  const rows = state.db.prepare(`SELECT e.id,e.session_id,e.task_id,e.type,e.time,e.data,n.name,r.read_at FROM events e
    LEFT JOIN session_names n ON n.session_id=e.session_id
    LEFT JOIN service_notification_reads r ON r.event=e.id
    WHERE e.type IN (${types.map(() => '?').join(',')}) ${after === undefined ? '' : 'AND e.id>?'}
    ORDER BY e.id ${after === undefined ? 'DESC' : 'ASC'} LIMIT 100`).all(...types, ...(after === undefined ? [] : [after]))
  if (after === undefined) rows.reverse()
  const items = rows.map(row => {
    const status = row.type === 'reminder.due' ? 'reminder' : row.type === 'delivery.pending' ? 'confirmation' : String(row.type).slice(5), data = JSON.parse(String(row.data))
    const title = ({ completed: '任务已完成', failed: '任务执行失败', blocked: '任务需要核对', interrupted: '任务等待恢复', waiting: '任务需要你的回复' } as Record<string, string>)[status]!
    return { id: Number(row.id), session: String(row.session_id), task: row.task_id === null ? null : String(row.task_id), status, time: String(row.time),
      title: status === 'reminder' ? '提醒到时间了' : status === 'confirmation' ? '交付等待确认' : title, read: !!row.read_at,
      sessionName: row.name ?? '未命名对话', text: String(data.text ?? data.reason ?? '').slice(0, 300),
      ...(status === 'reminder' ? { occurrence: data.occurrence } : {}) }
  })
  return { items, cursor: items.at(-1)?.id ?? after ?? 0 }
}
export function readNotifications(state: ServiceState, input: { id?: number; through?: number }) {
  if (input.id !== undefined && !state.db.prepare(`SELECT id FROM events WHERE id=? AND type IN (${notificationTypes.map(() => '?').join(',')})`).get(input.id, ...notificationTypes)) throw new Error('Notification not found')
  state.db.prepare(`INSERT OR IGNORE INTO service_notification_reads(event,read_at)
    SELECT id,? FROM events WHERE ${input.id !== undefined ? 'id=?' : 'id<=?'} AND type IN (${notificationTypes.map(() => '?').join(',')})`)
    .run(new Date().toISOString(), input.id ?? input.through!, ...notificationTypes)
  return { ok: true }
}
