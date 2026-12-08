import type { Config } from '../config.ts'
import type { Message } from '../contracts.ts'
import { uniqueMedia } from '../media.ts'

export function textBudget(config: Config) {
  const reserve = Math.min(4096, config.maxOutputTokens)
  const budget = Math.min(config.maxInputTokens ?? config.contextWindow, config.contextWindow - config.maxOutputTokens - reserve)
  if (budget <= 0) throw new Error('Model contextWindow cannot accommodate maxOutputTokens and continuation reserve')
  return budget
}
export function estimateTextTokens(encoded: string) {
  let ascii = 0
  for (const character of encoded) if (character.codePointAt(0)! < 128) ascii++
  return Math.max(1, Math.ceil(ascii / 3) + Math.ceil((Buffer.byteLength(encoded) - ascii) / 2) + 16)
}
export function admitInput(messages: Message[], config: Config, outputTokens: number) {
  const inputLimit = Math.min(config.maxInputTokens ?? config.contextWindow, config.contextWindow - Math.min(4096, outputTokens) - 64)
  const textTokensEstimate = estimateTextTokens(JSON.stringify(messages.map(({ media: _media, ...message }) => message)))
  const media = uniqueMedia(messages)
  for (const item of media) if (!config.inputTypes.includes(item.kind)) throw new Error(`Configured model does not accept ${item.kind} input`)
  const mediaTokensEstimate = media.reduce((sum, item) => sum + (item.tokenEstimate ?? config.mediaTokenReserve), 0)
  if (textTokensEstimate + mediaTokensEstimate > inputLimit) throw new Error(`Required model input exceeds capacity: estimated ${textTokensEstimate + mediaTokensEstimate}, limit ${inputLimit}. Estimates are not provider usage.`)
  return { textTokensEstimate, mediaTokensEstimate, inputLimit, outputTokens: Math.min(outputTokens, config.maxOutputTokens,
    config.contextWindow - textTokensEstimate - mediaTokensEstimate - 64), estimation: 'source text_mixed_admission.v2 + configured media reserve; not billing' }
}
