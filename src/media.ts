import { readFile, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import type { MediaReference, Message } from './contracts.ts'
import type { AccessPolicy } from './permissions.ts'

const types: Record<string, [MediaReference['kind'], string]> = {
  '.png': ['image', 'image/png'], '.jpg': ['image', 'image/jpeg'], '.jpeg': ['image', 'image/jpeg'], '.webp': ['image', 'image/webp'],
  '.wav': ['audio', 'audio/wav'], '.mp3': ['audio', 'audio/mpeg'], '.mp4': ['video', 'video/mp4'], '.webm': ['video', 'video/webm']
}
function matchesType(bytes: Buffer, mime: string) {
  if (mime === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  if (mime === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (mime === 'image/webp') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
  if (mime === 'audio/wav') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE'
  if (mime === 'audio/mpeg') return bytes.toString('ascii', 0, 3) === 'ID3' || bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0
  if (mime === 'video/mp4') return bytes.toString('ascii', 4, 8) === 'ftyp'
  return mime === 'video/webm' && bytes.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex'))
}
export async function mediaReference(file: string, source: string, maxBytes: number, policy?: AccessPolicy): Promise<MediaReference> {
  const absolute = policy ? policy.assertPath(file) : path.resolve(file)
  const type = types[path.extname(absolute).toLowerCase()]
  if (!type) throw new Error('Unsupported media extension')
  const info = await stat(absolute)
  if (!info.isFile() || info.size > maxBytes) throw new Error(`Media is not a file or exceeds ${maxBytes} bytes`)
  const bytes = await readFile(absolute)
  if (bytes.length > maxBytes || !matchesType(bytes, type[1])) throw new Error(`Media content does not match its declared type or size limit: ${file}`)
  return { path: absolute, kind: type[0], mime: type[1], sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, source }
}
export async function mediaData(reference: MediaReference, maxBytes: number, policy?: AccessPolicy) {
  const actual = await mediaReference(reference.path, reference.source, maxBytes, policy)
  if (actual.sha256 !== reference.sha256 || actual.bytes !== reference.bytes || actual.mime !== reference.mime || actual.kind !== reference.kind)
    throw new Error(`Media changed since selection: ${reference.path}. Read it again before use.`)
  const bytes = await readFile(actual.path)
  if (createHash('sha256').update(bytes).digest('hex') !== reference.sha256) throw new Error('Media changed during read')
  return bytes.toString('base64')
}
// Select only actual successful observations from persisted messages. The model
// cannot create media authority by placing a path in ordinary prose.
export function observationMedia(content: string): MediaReference[] {
  try { const body = JSON.parse(content); return body.type === 'observation' && body.ok && !body.unknown ? body.media ?? [] : [] }
  catch { return [] }
}
export function uniqueMedia(messages: Message[]) {
  return [...new Map(messages.flatMap(message => message.media ?? []).map(item => [`${item.path}:${item.sha256}`, item])).values()]
}
export function taskMedia(rows: { id: number; task_id: string; content: string; media?: MediaReference[] }[], task: string) {
  const selected = new Map<string, { row: number; media: MediaReference }>()
  for (const row of rows.filter(row => row.task_id === task)) {
    for (const media of [...row.media ?? [], ...observationMedia(row.content)]) selected.set(media.path, { row: row.id, media })
  }
  return selected
}
