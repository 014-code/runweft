import { readFile } from 'node:fs/promises'

// Read-only release acceptance. Credential values and response bodies never
// enter stdout. No domain/provider account is provisioned by this command.
const [origin, credential] = process.argv.slice(2)
if (!origin || !credential) throw new Error('Usage: node deploy/verify.mjs https://agent.example.com /private/path/access-token')
const url = new URL(origin)
if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '10.0.2.2'].includes(url.hostname))) throw new Error('Public acceptance requires HTTPS')
if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Use an origin without credentials or paths')
const token = (await readFile(credential, 'utf8')).trim()
const get = async (route, authorized = true) => fetch(`${url.origin}${route}`, {
  headers: authorized ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(15000), redirect: 'error' })
const health = await get('/healthz', false)
if (health.status !== 200 || (await health.json()).name !== 'Runweft') throw new Error('Health check failed')
if ((await get('/v1/reminders', false)).status !== 401) throw new Error('Unauthenticated private endpoint was not rejected')
for (const route of ['/v1/sessions', '/v1/reminders', '/v1/todos', '/v1/notifications', '/v1/push/devices']) {
  const response = await get(route)
  if (response.status !== 200) throw new Error(`${route}: HTTP ${response.status}`)
  const body = await response.json()
  if (route === '/v1/reminders' && (!Array.isArray(body.reminders) || body.timeZone !== 'Asia/Shanghai')) throw new Error('Reminder contract mismatch')
  console.log(`PASS ${route}`)
}
console.log(`PASS ${url.origin}: health, credential boundary and personal APIs. This does not prove mobile network or remote push delivery.`)
