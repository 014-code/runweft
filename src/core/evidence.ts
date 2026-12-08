import { z } from 'zod'
export const EvidenceSchema = z.object({ ref: z.string(), path: z.string().refine(value => !value || value.startsWith('/'), 'Use a JSON Pointer').optional(), quote: z.string().min(1) }).strict()
export function matchesEvidence(body: string, evidence: z.infer<typeof EvidenceSchema>) {
  if (!evidence.path) return body.includes(evidence.quote)
  let value: unknown = JSON.parse(body)
  for (const part of evidence.path.slice(1).split('/').map(value => value.replace(/~1/g, '/').replace(/~0/g, '~'))) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return false
    value = (value as Record<string, unknown>)[part]
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return typeof text === 'string' && text.includes(evidence.quote)
}
export function quoteLocations(body: string, quote: string): string[] {
  const found: string[] = []
  const walk = (value: unknown, pointer: string) => {
    if (found.length >= 12) return
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
      const text = typeof value === 'string' ? value : JSON.stringify(value)
      if (text?.includes(quote)) found.push(pointer)
      return
    }
    if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) walk(child, `${pointer}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`)
  }
  walk(JSON.parse(body), '')
  return found
}
