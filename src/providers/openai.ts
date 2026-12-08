import type { Completion, Message, Provider, Usage } from '../contracts.ts'
import type { Config } from '../config.ts'
import type { AccessPolicy } from '../permissions.ts'
import { serializeMessages } from './messages.ts'
import { admitInput, textBudget } from './capacity.ts'
export class ProviderHttpError extends Error {
  readonly status: number
  readonly retryAfterMs: number
  constructor(status: number, retryAfter: string | null) {
    super(`Model HTTP ${status}; verify provider configuration or quota`)
    this.status = status
    const seconds = Number(retryAfter)
    this.retryAfterMs = retryAfter && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000
  }
}

export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader(), decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
      buffer = buffer.replace(/\r\n/g, '\n')
      let boundary: number
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2)
        const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
        if (data) yield data
      }
      if (done) {
        const data = buffer.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
        if (data) yield data
        break
      }
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
}

export class OpenAIProvider implements Provider {
  private readonly config: Config
  readonly identity: { model: string; protocol: string; endpoint: string }
  readonly inputBudgetBytes: number
  private readonly policy?: AccessPolicy
  constructor(config: Config, policy?: AccessPolicy) {
    this.config = config
    this.policy = policy
    this.inputBudgetBytes = Math.min(config.contextBytes, textBudget(config))
    const endpoint = new URL(`${config.baseUrl.replace(/\/$/, '')}/chat/completions`)
    endpoint.username = ''; endpoint.password = ''; endpoint.search = ''
    this.identity = { model: config.model, protocol: 'chat', endpoint: endpoint.toString() }
    if (!config.apiKey) throw new Error('Set RUNWEFT_API_KEY (or OPENAI_API_KEY), or apiKey in your private config.json')
  }
  contextBudget(media: import('../contracts.ts').MediaReference[]) {
    return Math.min(this.config.contextBytes, textBudget(this.config) - media.reduce((n, item) => n + (item.tokenEstimate ?? this.config.mediaTokenReserve), 0))
  }
  async complete(messages: Message[], signal: AbortSignal, delta: (text: string) => void, options?: { continuation: boolean; maxOutputTokens?: number }): Promise<Completion> {
    const maxOutputTokens = admitInput(messages, this.config, Math.min(options?.maxOutputTokens ?? this.config.maxOutputTokens, this.config.maxOutputTokens)).outputTokens
    const serialized = await serializeMessages(messages, { ...this.config, protocol: 'chat' }, this.policy)
    signal.throwIfAborted()
    const response = await fetch(`${this.config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST', signal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.config.apiKey}` },
      body: JSON.stringify({ model: this.config.model, messages: serialized, stream: true,
        ...(this.config.reasoningEffort ? { reasoning_effort: this.config.reasoningEffort } : {}),
        stream_options: { include_usage: true }, ...(options?.continuation ? {} : { response_format: { type: 'json_object' } }), max_tokens: maxOutputTokens })
    })
    // Do not persist vendor error bodies: some gateways include request headers.
    if (!response.ok) { await response.body?.cancel(); throw new ProviderHttpError(response.status, response.headers.get('retry-after')) }
    if (!response.body) throw new Error('Model returned no stream')
    let text = '', finishReason: string | null = null, terminal = false
    let usage: Usage = { inputTokens: null, outputTokens: null }
    try { for await (const data of sseData(response.body)) {
      if (data === '[DONE]') { terminal = true; break }
      const chunk = JSON.parse(data)
      if (chunk.error) throw new Error('Provider reported an error in the stream')
      const choice = chunk.choices?.[0]
      if (choice?.finish_reason) finishReason = choice.finish_reason
      const content = choice?.delta?.content
      if (typeof content === 'string') { text += content; delta(content) }
      if (chunk.usage) usage = {
        inputTokens: Number.isSafeInteger(chunk.usage.prompt_tokens) ? chunk.usage.prompt_tokens : null,
        outputTokens: Number.isSafeInteger(chunk.usage.completion_tokens) ? chunk.usage.completion_tokens : null,
        ...(chunk.usage.prompt_tokens_details ? { cachedInputTokens: chunk.usage.prompt_tokens_details.cached_tokens ?? null } : {}),
        ...(chunk.usage.completion_tokens_details ? { reasoningTokens: chunk.usage.completion_tokens_details.reasoning_tokens ?? null } : {})
      }
    } } catch (error) {
      throw Object.assign(error instanceof Error ? error : new Error('Model stream failed'), { receivedUsage: usage })
    }
    if (!terminal && !finishReason) throw Object.assign(new Error('Model stream ended without a terminal receipt; partial output was not executed'), { receivedUsage: usage })
    if (!text.trim()) throw Object.assign(new Error('Model returned no decision text'), { receivedUsage: usage })
    return { text, usage, finishReason, requestId: response.headers.get('x-request-id') ?? undefined }
  }
}
