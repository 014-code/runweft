import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { mediaReference } from '../media.ts'
import type { MediaReference, ToolContext } from '../contracts.ts'

export async function mcpMedia(result: Record<string, unknown>, context: ToolContext, maxBytes = 20 * 1024 * 1024) {
  const media: MediaReference[] = [], content: unknown[] = []
  const extensions: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'audio/wav': '.wav', 'audio/mpeg': '.mp3' }
  for (const block of (result.content ?? []) as Record<string, unknown>[]) {
    if (!['image', 'audio'].includes(String(block.type)) || typeof block.data !== 'string') { content.push(block); continue }
    const extension = extensions[String(block.mimeType)]
    if (!extension) throw new Error(`Unsupported MCP inline media type: ${block.mimeType}`)
    if (block.data.length > Math.ceil(maxBytes * 4 / 3) + 4) throw new Error('MCP media exceeds local byte limit')
    const bytes = Buffer.from(block.data, 'base64'), hash = createHash('sha256').update(bytes).digest('hex')
    const directory = path.join(context.logDirectory, 'media')
    await mkdir(directory, { recursive: true })
    const file = path.join(directory, `${hash}${extension}`)
    await writeFile(file, bytes)
    const reference = await mediaReference(file, `call:${context.callId}`, maxBytes)
    media.push(reference)
    content.push({ type: block.type, mimeType: block.mimeType, localReference: reference, note: 'Original bytes retained as a local file, not inline session text' })
  }
  return { output: { ...result, content }, media }
}
