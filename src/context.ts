import { createHash } from 'node:crypto'
import type { Message } from './contracts.ts'

// Adapted from the source Harness policy: original bodies remain in storage;
// only old, known observations are elided in the model's sending copy.
export function projectContext(messages: Message[], maxBytes: number): Message[] {
  const result = messages.map(message => ({ ...message }))
  const bytes = () => Buffer.byteLength(JSON.stringify(result))
  const protectedIndexes = new Set([0, result.length - 1, result.length - 2])
  for (let i = result.length - 1; i >= 0; i--) {
    if (result[i]?.role === 'user') { protectedIndexes.add(i); break }
  }
  for (let i = 1; i < result.length - 2 && bytes() > maxBytes; i++) {
    const message = result[i]!
    if (protectedIndexes.has(i) || message.role === 'user') continue
    let value: Record<string, unknown>
    try { value = JSON.parse(message.content) } catch { continue }
    let wrapper: Record<string, unknown> | undefined
    if (value.type === 'untrusted_observation_or_feedback' && typeof value.content === 'string') {
      wrapper = value
      try { value = JSON.parse(value.content as string) } catch { continue }
    }
    if (value.type !== 'observation' || value.unknown || message.content.length < 3000) continue
    const original = message.content
    const compacted = { ...value, output: {
      compacted: true, originalBytes: Buffer.byteLength(original),
      sha256: createHash('sha256').update(original).digest('hex'),
      excerpt: JSON.stringify(value.output).slice(0, 1800),
      note: 'Full result remains in session storage and process log files. Elision is not evidence of success or non-execution.'
    } }
    message.content = JSON.stringify(wrapper ? { ...wrapper, content: JSON.stringify(compacted) } : compacted)
  }
  if (bytes() > maxBytes) throw new Error('Required context exceeds the configured contextBytes; original history is preserved. Increase the limit or start a new session with an explicit handoff.')
  return result
}
