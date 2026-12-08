import type { Provider, Message, Usage } from '../contracts.ts'
import { errorText } from '../contracts.ts'
import type { Store } from '../storage.ts'
import { digest } from './ledger.ts'
import { classifyFailure } from './failures.ts'
import { setTimeout as delay } from 'node:timers/promises'

type ModelCallOptions = { store: Store; provider: Provider; task: string; purpose: string;
  messages: Message[]; signal: AbortSignal; maxBytes: number; retryGeneration?: boolean; emit(type: string, data: Record<string, unknown>, durable?: boolean): void }

export async function modelCall(options: ModelCallOptions): Promise<string> {
  while (true) {
    options.signal.throwIfAborted()
    try { return await attemptCandidate(options) }
    catch (error) {
      const failure = classifyFailure(error, options.signal)
      if (options.retryGeneration === false || !['provider_transient', 'transport_unconfirmed'].includes(failure.category)) throw error
      const retryAfterMs = Math.max(1000, Number((error as { retryAfterMs?: number }).retryAfterMs) || 1000)
      options.emit('model.recovering', { purpose: options.purpose, ...failure, retryAfterMs,
        note: 'Original failed exchange and nullable usage are retained. Only unexecuted model generation is retried; no tool intent is replayed.' })
      await delay(retryAfterMs, undefined, { signal: options.signal })
    }
  }
}

async function attemptCandidate(options: { store: Store; provider: Provider; task: string; purpose: string;
  messages: Message[]; signal: AbortSignal; maxBytes: number; emit(type: string, data: Record<string, unknown>, durable?: boolean): void }) {
  const { store, task, purpose, messages, signal, emit } = options
  const provider = options.provider.forRequest?.(messages) ?? options.provider
  await provider.prepare?.(messages)
  const callId = store.beginCall(task, 'model', purpose, { inputDigest: digest(messages), provider: provider.identity })
  emit('model.started', { callId, purpose })
  let text = '', finishReason: string | null = null
  const turns = [...messages]
  try {
    do {
      signal.throwIfAborted()
      const before = text.length, started = Date.now()
      let usage: Usage | undefined
      let requestId: string | undefined
      try {
        const completion = await provider.complete(turns, signal, delta => {
          text += delta; emit('model.delta', { delta, purpose }, false)
        }, { continuation: turns.length > messages.length, maxOutputTokens: ['history_summary', 'user_facts'].includes(purpose) ? 1600 : undefined })
        usage = completion.usage
        requestId = completion.requestId
        if (text.length === before) text += completion.text
        finishReason = completion.finishReason
        if (finishReason === 'length') {
          // Keep the complete concatenated prefix in one assistant turn.
          turns.splice(messages.length, turns.length, { role: 'assistant', content: text },
            { role: 'user', content: 'Continue the exact JSON suffix from the truncated prefix. Do not restart or repeat the object.' })
          if (text.length === before) throw new Error('Truncated output made no progress; original output retained')
          if (Buffer.byteLength(JSON.stringify(turns)) > options.maxBytes) throw new Error('Continuation exceeds actual configured input capacity; prefix retained')
          emit('model.continuing', { callId, purpose })
        }
      } catch (error) {
        const received = (error as { receivedUsage?: Usage }).receivedUsage
        if (received) usage = received
        requestId = (error as { requestId?: string }).requestId
        throw error
      } finally {
        emit('model.usage', { callId, purpose, inputTokens: usage?.inputTokens ?? null, outputTokens: usage?.outputTokens ?? null,
          cachedInputTokens: usage?.cachedInputTokens ?? null, reasoningTokens: usage?.reasoningTokens ?? null,
          provider: provider.identity, requestId: requestId ?? null, elapsedMs: Date.now() - started })
      }
    } while (finishReason === 'length')
    if (finishReason && !['stop', 'length'].includes(finishReason)) throw new Error(`Model terminated with ${finishReason}; candidate not executed`)
    store.endCall(callId, 'succeeded', { text, finishReason })
    return text
  } catch (error) {
    store.endCall(callId, 'failed', { error: errorText(error), partialText: text })
    throw error
  }
}
