import type { Message } from '../contracts.ts'
import type { Config } from '../config.ts'
import type { AccessPolicy } from '../permissions.ts'
import { mediaData } from '../media.ts'

export async function serializeMessages(messages: Message[], config: Config, policy?: AccessPolicy) {
  const result: { role: Message['role']; content: string | Record<string, unknown>[] }[] = []
  for (const message of messages) {
    if (!message.media?.length) { result.push({ role: message.role, content: message.content }); continue }
    if (message.role !== 'user') throw new Error('Media must be projected as untrusted user content')
    const parts: Record<string, unknown>[] = [{ type: config.protocol === 'responses' ? 'input_text' : 'text', text: message.content }]
    for (const item of message.media) {
      if (!config.inputTypes.includes(item.kind)) throw new Error(`Configured model does not accept ${item.kind}`)
      const data = await mediaData(item, config.maxMediaBytes, policy), url = `data:${item.mime};base64,${data}`
      if (item.kind === 'image') parts.push(config.protocol === 'responses' ? { type: 'input_image', image_url: url } : { type: 'image_url', image_url: { url } })
      else if (item.kind === 'audio') {
        if (config.protocol === 'responses') throw new Error('Responses audio input is not supported by the migrated desktop protocol; use a compatible chat audio model')
        parts.push({ type: 'input_audio', input_audio: { data, format: item.mime === 'audio/wav' ? 'wav' : 'mp3' } })
      } else parts.push(config.protocol === 'responses' ? { type: 'input_video', video_url: url } : { type: 'video_url', video_url: { url } })
    }
    result.push({ role: message.role, content: parts })
  }
  return result
}
