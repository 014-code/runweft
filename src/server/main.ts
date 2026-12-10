import path from 'node:path'
import os from 'node:os'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { loadConfig } from '../config.ts'
import { PersonalService } from './service.ts'
import { personalHttp } from './http.ts'
import { docker } from './docker.ts'

export async function serve(options: { root?: string; port?: number; address?: string; rotate?: boolean } = {}) {
  if (process.getuid?.() === 0) throw new Error('Run the personal server as a non-root user with Docker access')
  const root = path.resolve(options.root ?? process.env.RUNWEFT_SERVER_HOME ?? path.join(os.homedir(), '.runweft-server'))
  await mkdir(root, { recursive: true, mode: 0o700 })
  const image = process.env.RUNWEFT_EXEC_IMAGE ?? 'runweft-worker:local'
  // Acquire ownership before touching the access credential or dispatching work.
  const service = new PersonalService({ root, config: await loadConfig(), image })
  let server: ReturnType<typeof personalHttp> | undefined
  try {
    const tokenFile = path.join(root, 'access-token')
    let token = process.env.RUNWEFT_ACCESS_TOKEN ?? ''
    if (token && options.rotate) throw new Error('Rotate RUNWEFT_ACCESS_TOKEN in the environment, then restart the service')
    if (!token) {
      if (!options.rotate) {
        try { token = (await readFile(tokenFile, 'utf8')).trim() }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
      }
      if (!token) {
        token = randomBytes(32).toString('base64url')
        await writeFile(tokenFile, `${token}\n`, { mode: 0o600 })
        console.log(`Personal credential created at ${tokenFile}. Copy it to the app; never put it in a URL.`)
      }
    }
    if (token.length < 32) throw new Error('Personal access credential must contain at least 32 characters')
    await docker(['image', 'inspect', image])
    const http = server = personalHttp(service, token)
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject)
      http.listen(options.port ?? 8787, options.address ?? '127.0.0.1', resolve)
    })
    await service.start()
    console.log(`Runweft personal server listening on ${options.address ?? '127.0.0.1'}:${options.port ?? 8787}`)
    let closing = false
    const shutdown = () => { void close().catch(error => console.error(String(error))) }
    const close = async () => {
      if (closing) return
      closing = true
      process.removeListener('SIGINT', shutdown); process.removeListener('SIGTERM', shutdown)
      http.close(); http.closeAllConnections()
      await service.close()
    }
    process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown)
    return { service, server: http, close }
  } catch (error) { server?.close(); server?.closeAllConnections(); await service.close(); throw error }
}
