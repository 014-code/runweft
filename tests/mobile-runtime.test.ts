import test from 'node:test'
import assert from 'node:assert/strict'
import { conversationRounds, activityHistory, activityLabel, toolLabel } from '../apps/mobile/runtime-view.ts'

test('runtime rows stay in their original task after another conversation round starts', () => {
  const call = { id: 'c1', taskId: 't1', name: 'exec', status: 'succeeded', args: { program: 'ffmpeg', args: ['-version'] }, result: { ok: true } }
  const phase = { id: 4, taskId: 't1', type: 'context.compacted', time: '2026-12-09T00:00:00Z', data: {} }
  const rounds = conversationRounds({ messages: [
    { id: 1, taskId: 't1', role: 'user', content: 'render' },
    { id: 2, taskId: 't1', role: 'assistant', content: 'done' },
    { id: 3, taskId: 't2', role: 'user', content: 'next' },
  ], tasks: [{ id: 't1', status: 'completed', created_at: '' }, { id: 't2', status: 'running', created_at: '' }],
  toolCalls: [call], activityEvents: [phase], requests: [], events: [], cursor: 4, deliveries: [], schedules: [] })
  assert.equal(rounds.length, 2)
  assert.equal(rounds[0]!.calls[0]!.id, 'c1')
  assert.equal(rounds[1]!.calls.length, 0)
  assert.equal(rounds[0]!.status, 'completed')
  assert.equal(toolLabel(call), '已运行 ffmpeg -version')
  const events = [{ ...phase, id: 1, type: 'tool.started', data: { callId: 'c1' } },
    { ...phase, id: 2, type: 'tool.finished', data: { callId: 'c1' } }, phase]
  const history = activityHistory([call], events)
  assert.equal(history.length, 2)
  assert.equal(history[0]!.call?.id, 'c1')
  assert.equal(history[1]!.event?.type, 'context.compacted')
})

test('model usage receipts are not displayed as successful compression', () => {
  assert.equal(activityLabel({ id: 1, type: 'model.usage', time: '', data: { purpose: 'history_summary' } }), '已结束：压缩历史上下文')
  assert.equal(activityLabel({ id: 2, type: 'context.summary_rejected', time: '', data: {} }), '上下文摘要未通过校验')
})
