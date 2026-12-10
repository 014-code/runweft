import { realpath, stat } from 'node:fs/promises'
import { open } from 'node:fs/promises'
import path from 'node:path'

// Downloads and container working directories must resolve inside the session.
export async function sessionFile(root: string, name: string) {
  const base = await realpath(root), file = await realpath(path.resolve(base, name))
  const relative = path.relative(base, file)
  if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) throw new Error('File is outside the session workspace')
  if (!(await stat(file)).isFile()) throw new Error('Not a regular file')
  return file
}
export async function tail(file: string, limit = 24000) {
  const handle = await open(file, 'r')
  try {
    const size = (await handle.stat()).size, data = Buffer.alloc(Math.min(size, limit))
    await handle.read(data, 0, data.length, Math.max(0, size - limit))
    return data.toString('utf8')
  } finally { await handle.close() }
}
export const mime = (file: string) => ({ '.mp4': 'video/mp4', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8' }[path.extname(file).toLowerCase()] ?? 'application/octet-stream')
