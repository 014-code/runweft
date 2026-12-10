import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID, createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Config } from './config.ts'
import type { Store } from './storage.ts'
import type { Provider } from './contracts.ts'
import { modelCall } from './core/model-call.ts'
import { memoryRuntime, packageRoot, runHost } from './execution/assets.ts'

type Context = { task: string; session: string; signal: AbortSignal; emit(type: string, data: Record<string, unknown>, durable?: boolean): void }
export class MemorySDK {
  readonly root: string; readonly config: Config; readonly provider: Provider; readonly store: Store
  private readonly active = new Map<string, Context>()
  private readonly exchanges = new Set<Promise<void>>()
  private readonly server = createServer((request, response) => {
    const exchange = this.proxy(request, response)
    this.exchanges.add(exchange)
    void exchange.finally(() => this.exchanges.delete(exchange))
  })
  private ready?: Promise<void>
  private base = ''; private owner = ''
  readonly runtimeHome: string
  constructor(root: string, config: Config, provider: Provider, store: Store, runtimeHome = root) { this.root = root; this.config = config; this.provider = provider; this.store = store; this.runtimeHome = runtimeHome }
  private async prepare() {
    const directory = path.join(this.root, 'memory-sdk'); await mkdir(directory, { recursive: true })
    const identity = path.join(directory, 'owner.json')
    if (!existsSync(identity)) await writeFile(identity, JSON.stringify({ installationId: randomUUID() }), { flag: 'wx' })
    this.owner = JSON.parse(await readFile(identity, 'utf8')).installationId
    const defaults = JSON.parse(await readFile(path.join(packageRoot, 'vendor/memory/defaults.json'), 'utf8'))
    defaults.storage.data_dir = path.join(directory, 'data')
    // Real provider reasoning exceeded the SDK's former 45s transport deadline.
    // Keep the original bounded deadlines, with enough time for that exchange.
    defaults.runtime.request_timeout_seconds = 180
    defaults.runtime.total_timeout_seconds = 600
    for (const task of Object.values(defaults.tasks) as Record<string, string>[]) for (const key of Object.keys(task)) task[key] = path.join(packageRoot, 'vendor/memory/prompts', task[key]!)
    await writeFile(path.join(directory, 'config.json'), JSON.stringify(defaults))
    this.server.listen(0, '127.0.0.1'); await once(this.server, 'listening')
    this.base = `http://127.0.0.1:${(this.server.address() as { port: number }).port}/v1`
  }
  async invoke(op: string, fields: Record<string, unknown>, context: Context): Promise<any> {
    await (this.ready ??= this.prepare())
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(600_000)])
    const runtime = await memoryRuntime(this.runtimeHome, signal), token = randomUUID()
    const embedding = this.config.embedding
    const env: NodeJS.ProcessEnv = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, TEMP: process.env.TEMP,
      PATH: path.dirname(runtime.python), PYTHONIOENCODING: 'utf-8', RUNWEFT_MEMORY_PROXY_URL: this.base, RUNWEFT_MEMORY_PROXY_TOKEN: token,
      RUNWEFT_EMBEDDING_ID: embedding.model, RUNWEFT_EMBEDDING_DIMENSIONS: String(embedding.dimensions),
      RUNWEFT_EMBEDDING_SPACE: createHash('sha256').update(`${embedding.baseUrl ?? this.config.baseUrl}:${embedding.protocol}:${embedding.model}:${embedding.dimensions}`).digest('hex'),
      MEM0_TELEMETRY: 'false', DO_NOT_TRACK: '1' }
    this.active.set(token, { ...context, signal })
    const request: Record<string, unknown> = { schema_version: 2, request_id: randomUUID(), op, identity: { user_id: this.owner,
      project_id: fields.projectId ?? createHash('sha256').update(this.store.session(context.session).cwd).digest('hex'), session_id: context.session, turn_id: fields.turnId ?? context.task }, ...fields }
    delete request.projectId; delete request.turnId
    try {
      const result = await runHost(runtime.python, ['-I', '-B', path.join(packageRoot, 'vendor/memory/entry.py'), path.join(this.root, 'memory-sdk/config.json')],
        { env, input: JSON.stringify(request), signal })
      signal.throwIfAborted()
      if (result.code) throw new Error(`Memory SDK process failed: ${result.stderr.slice(-1000)}`)
      const receipt = JSON.parse(result.stdout)
      if (!receipt.ok) throw Object.assign(new Error(`Memory SDK ${receipt.error?.code}: ${receipt.error?.message}`), { receipt, unknown: receipt.error?.outcome_unknown })
      return receipt.data
    } finally { this.active.delete(token) }
  }
  private async proxy(request: IncomingMessage, response: ServerResponse) {
    const context = this.active.get((request.headers.authorization ?? '').replace(/^Bearer /, ''))
    if (!context || request.headers.origin) { response.writeHead(403).end(); return }
    const disconnected = new AbortController()
    const disconnect = () => { if (!response.writableFinished) disconnected.abort(new Error('Memory SDK client disconnected; original exchange outcome retained')) }
    response.once('close', disconnect)
    const timeout = Math.min(300_000, Math.max(1, Number(request.headers['x-runweft-timeout-ms']) || 180_000))
    const signal = AbortSignal.any([context.signal, disconnected.signal, AbortSignal.timeout(timeout)])
    const exchangeContext = { ...context, signal }
    try {
      let text = ''; for await (const chunk of request) { text += chunk; if (Buffer.byteLength(text) > 1024 * 1024) throw new Error('SDK model input exceeds limit') }
      const body = JSON.parse(text)
      if (request.url === '/v1/chat/completions') {
        const output = await modelCall({ store: this.store, provider: this.provider, task: context.task, purpose: 'memory_sdk_chat',
          signal, retryGeneration: false, maxBytes: this.config.contextBytes, emit: context.emit, messages: body.messages })
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: output }, finish_reason: 'stop' }], usage: null }))
      } else if (request.url === '/v1/embeddings') {
        const result = await this.embed(body.input, exchangeContext)
        response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(result))
      } else response.writeHead(404).end()
    } catch (error) {
      if (!response.headersSent) response.writeHead(502, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ error: { code: 'model_exchange_failed', message: String(error).slice(0, 500) } }))
    } finally { response.off('close', disconnect) }
  }
  private async embed(input: unknown, context: Context) {
    if (!Array.isArray(input) || input.length !== 1 || typeof input[0] !== 'string') throw new Error('SDK embedding requires one actual text per physical exchange')
    const config = this.config.embedding, base = config.baseUrl ?? this.config.baseUrl
    const endpoint = `${base.replace(/\/$/, '')}/${config.protocol === 'ark' ? 'embeddings/multimodal' : 'embeddings'}`
    const identity = { protocol: config.protocol, endpoint, model: config.model }
    const callId = this.store.beginCall(context.task, 'model', 'memory_sdk_embedding', { provider: identity, inputDigest: createHash('sha256').update(input[0]).digest('hex') })
    let usage: any = null, requestId: string | null = null
    try {
      const response = await fetch(endpoint, { method: 'POST', signal: context.signal,
        headers: { Authorization: `Bearer ${config.apiKey ?? this.config.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: config.model, dimensions: config.dimensions, encoding_format: 'float', input: config.protocol === 'ark' ? [{ type: 'text', text: input[0] }] : input }) })
      requestId = response.headers.get('x-request-id')
      if (!response.ok) { await response.body?.cancel(); throw new Error(`Embedding HTTP ${response.status}`) }
      const body = await response.json() as any; usage = body.usage ?? null
      const vector = Array.isArray(body.data) ? body.data[0]?.embedding : body.data?.embedding
      if (!Array.isArray(vector) || vector.length !== config.dimensions || vector.some(value => typeof value !== 'number' || !Number.isFinite(value))) throw new Error('Invalid embedding count/dimensions/value')
      this.store.endCall(callId, 'succeeded', { requestId, usage, dimensions: vector.length })
      return { data: [{ index: 0, embedding: vector }], usage }
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : undefined
      this.store.endCall(callId, 'failed', { error: String(error), requestId, usage,
        cause: cause ? { name: cause.name, message: cause.message, code: (cause as NodeJS.ErrnoException).code ?? null } : null })
      throw error
    }
    finally { context.emit('model.usage', { callId, purpose: 'memory_sdk_embedding', provider: identity, requestId,
      inputTokens: usage?.prompt_tokens ?? usage?.input_tokens ?? null, outputTokens: usage?.completion_tokens ?? null }) }
  }
  async close() {
    if (this.server.listening) {
      this.server.closeAllConnections()
      await new Promise<void>(resolve => this.server.close(() => resolve()))
    }
    // Complete cancellation receipts before the host closes its SQLite store.
    await Promise.allSettled([...this.exchanges])
  }
}
