import { errorText } from '../contracts.ts'

export type FailureCategory = 'cancelled' | 'context_capacity' | 'provider_rejected' | 'provider_transient' | 'transport_unconfirmed' | 'invalid_candidate' | 'execution_failed' | 'effect_unknown' | 'storage_failure'
export function classifyFailure(error: unknown, signal?: AbortSignal): { category: FailureCategory; message: string; retry: 'none' | 'correct_input' | 'inspect_original' | 'resume' } {
  const message = errorText(error)
  if (signal?.aborted) return { category: 'cancelled', message, retry: 'none' }
  const code = (error as NodeJS.ErrnoException)?.code ?? ''
  const causeCode = (error as { cause?: { code?: string } })?.cause?.code
  const status = (error as { status?: number })?.status
  if (code.startsWith('ERR_SQLITE') || ['EIO', 'ENOSPC', 'EROFS'].includes(code)) return { category: 'storage_failure', message, retry: 'none' }
  if (message.includes('context') && /exceed|capacity|fit/i.test(message)) return { category: 'context_capacity', message, retry: 'correct_input' }
  if (status === 429 || status === 408 || status && status >= 500) return { category: 'provider_transient', message, retry: 'resume' }
  if (message.startsWith('Model HTTP')) return { category: 'provider_rejected', message, retry: 'correct_input' }
  if (message.includes('stream') || code === 'ECONNRESET' || causeCode && ['UND_ERR_SOCKET', 'ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(causeCode) || error instanceof TypeError && message === 'fetch failed') return { category: 'transport_unconfirmed', message, retry: 'resume' }
  return { category: 'execution_failed', message, retry: 'resume' }
}
