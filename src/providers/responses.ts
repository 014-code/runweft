import type { Completion, Message, Provider, Usage } from '../contracts.ts'
import type { Config } from '../config.ts'
import type { AccessPolicy } from '../permissions.ts'
import { admitInput, textBudget } from './capacity.ts'
import { serializeMessages } from './messages.ts'
import { ProviderHttpError, sseData } from './openai.ts'

export class ResponsesProvider implements Provider {
  readonly config: Config
  readonly policy?: AccessPolicy
  readonly identity: { model: string; protocol: string; endpoint: string }
  readonly inputBudgetBytes: number
  constructor(config: Config, policy?: AccessPolicy) {
    if (!config.apiKey) throw new Error('Set RUNWEFT_API_KEY or your private apiKey')
    this.config = config; this.policy = policy
    const endpoint = new URL(`${config.baseUrl.replace(/\/$/, '')}/responses`)
    endpoint.username = ''; endpoint.password = ''; endpoint.search = ''
    this.identity = { model: config.model, protocol: 'responses', endpoint: endpoint.toString() }
    this.inputBudgetBytes = Math.min(config.contextBytes, textBudget(config))
  }
  async complete(messages: Message[], signal: AbortSignal, delta: (text: string) => void,
    options?: { continuation: boolean; maxOutputTokens?: number }): Promise<Completion> {
    const config = this.config, maxOutputTokens = admitInput(messages, config, Math.min(options?.maxOutputTokens ?? config.maxOutputTokens, config.maxOutputTokens)).outputTokens
    const input = await serializeMessages(messages, { ...config, protocol: 'responses' }, this.policy)
    signal.throwIfAborted()
    const response = await fetch(`${config.baseUrl.replace(/\/$/, '')}/responses`, {
      method: 'POST', signal, headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: config.model, input, stream: true, store: false, max_output_tokens: maxOutputTokens,
        ...(config.reasoningEffort ? { reasoning: { effort: config.reasoningEffort } } : {}),
        ...(options?.continuation ? {} : { text: { format: { type: 'json_object' } } }) })
    })
    if (!response.ok) { await response.body?.cancel(); throw new ProviderHttpError(response.status, response.headers.get('retry-after')) }
    if (!response.body) throw new Error('Responses returned no stream')
    let text = '', finishReason: string | null = null, requestId = response.headers.get('x-request-id') ?? undefined
    let usage: Usage = { inputTokens: null, outputTokens: null }
    try {
      for await (const data of sseData(response.body)) {
        if (data === '[DONE]') continue
        const event = JSON.parse(data), result = event.response
        if (result?.id) requestId = result.id
        if (event.type === 'response.output_text.delta') { text += event.delta; delta(event.delta) }
        if (['response.completed', 'response.incomplete', 'response.failed'].includes(event.type)) {
          if (result?.usage) usage = {
            inputTokens: Number.isSafeInteger(result.usage.input_tokens) ? result.usage.input_tokens : null,
            outputTokens: Number.isSafeInteger(result.usage.output_tokens) ? result.usage.output_tokens : null,
            cachedInputTokens: result.usage.input_tokens_details?.cached_tokens ?? null,
            reasoningTokens: result.usage.output_tokens_details?.reasoning_tokens ?? null
          }
          const full = (result?.output ?? []).filter((item: any) => item.type === 'message').flatMap((item: any) => item.content ?? [])
            .filter((item: any) => item.type === 'output_text').map((item: any) => item.text).join('') as string
          if (full) {
            if (!full.startsWith(text)) throw new Error('Responses terminal text differs from streamed prefix')
            delta(full.slice(text.length)); text = full
          }
          if (event.type === 'response.completed' && result?.status === 'completed') finishReason = 'stop'
          else if (event.type === 'response.incomplete' && result?.incomplete_details?.reason === 'max_output_tokens') finishReason = 'length'
          else throw new Error('Responses did not complete; original partial output retained')
          break
        }
        if (event.type === 'error') throw new Error('Responses reported an error')
      }
      if (!finishReason) throw new Error('Responses ended without a terminal receipt')
      if (!text.trim()) throw new Error('Responses returned no decision text')
      return { text, usage, finishReason, requestId }
    } catch (error) { throw Object.assign(error instanceof Error ? error : new Error('Responses failed'), { receivedUsage: usage, requestId }) }
  }
  contextBudget(media: import('../contracts.ts').MediaReference[]) {
    return Math.min(this.config.contextBytes, textBudget(this.config) - media.reduce((n, item) => n + (item.tokenEstimate ?? this.config.mediaTokenReserve), 0))
  }
}
