import { fetch as streamingFetch } from 'expo/fetch'
import type { Connection } from './api'

export type Draft = { taskId?: string; text: string } | null
export type LiveLog = { callId: string; text: string } | null
export async function watchOutput(connection: Connection, session: string, signal: AbortSignal, update: (draft: Draft, log: LiveLog) => void) {
  const response = await streamingFetch(`${connection.url}/v1/sessions/${session}/live`, {
    headers: { Authorization: `Bearer ${connection.token}`, Accept: 'text/event-stream' }, signal,
  })
  if (!response.ok) throw new Error(`Live output HTTP ${response.status}`)
  if (!response.body) throw new Error('Live output has no response stream')
  const reader = response.body.getReader(), decoder = new TextDecoder()
  let buffer = ''
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let boundary: number
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2)
        for (const line of frame.split('\n')) if (line.startsWith('data: ')) { const data = JSON.parse(line.slice(6)); update(data.draft, data.log ?? null) }
      }
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
}
