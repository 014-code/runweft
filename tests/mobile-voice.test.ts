import test from 'node:test'
import assert from 'node:assert/strict'
import { appendDictation } from '../apps/mobile/voice-text.ts'

test('dictation preserves an existing draft, trims speech only, and ignores silence', () => {
  assert.equal(appendDictation('我已有的输入', '  明天下午三点提醒我  '), '我已有的输入\n明天下午三点提醒我')
  assert.equal(appendDictation('保留空白  ', '继续说话'), '保留空白  继续说话')
  assert.equal(appendDictation('不要删除', '   '), '不要删除')
  assert.equal(appendDictation('', '  记个待办  '), '记个待办')
})
