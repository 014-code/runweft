import { z } from 'zod'
import { GoalSchema } from './core/goal-schema.ts'
import { EvidenceSchema } from './core/evidence.ts'
import { MemoryCandidate } from './memory-contract.ts'

export const ActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('directive'), operation: z.enum(['add', 'replace', 'revoke']), targetId: z.string().optional(),
    text: z.string().optional(), source: z.object({ ref: z.string(), quote: z.string().min(1) }).strict() }).strict(),
  z.object({ type: z.literal('goal'), goal: GoalSchema }).strict(),
  z.object({ type: z.literal('tool'), commentary: z.string().optional(), name: z.string().min(1), args: z.record(z.string(), z.unknown()),
    initialGoal: GoalSchema.optional(),
    independence: z.object({ reason: z.string(), evidenceRefs: z.array(z.string()).min(1) }).strict().optional() }).strict(),
  z.object({ type: z.literal('reconcile'), callId: z.string(), conclusion: z.enum(['committed', 'not_committed']),
    evidence: z.array(EvidenceSchema).min(1), explanation: z.string() }).strict(),
  z.object({ type: z.literal('answer'), text: z.string().min(1), artifacts: z.array(z.string()).default([]), initialGoal: GoalSchema.optional(),
    memoryCandidates: z.array(MemoryCandidate).max(8).optional() }).strict(),
  z.object({ type: z.literal('ask'), text: z.string().min(1), initialGoal: GoalSchema.optional() }).strict()
])
export type Action = z.infer<typeof ActionSchema>
export type MediaReference = { path: string; mime: string; sha256: string; bytes: number; kind: 'image' | 'audio' | 'video'; source: string; tokenEstimate?: number }
export type Message = { role: 'system' | 'user' | 'assistant'; content: string; media?: MediaReference[] }
export type Usage = { inputTokens: number | null; outputTokens: number | null; cachedInputTokens?: number | null; reasoningTokens?: number | null }
export type Completion = { text: string; usage: Usage; finishReason: string | null; requestId?: string }
export interface Provider {
  forRequest?(messages: Message[]): Provider
  prepare?(messages: Message[]): void | Promise<void>
  identity?: { model: string; protocol: string; endpoint: string }
  inputBudgetBytes?: number
  contextBudget?(media: MediaReference[]): number
  complete(messages: Message[], signal: AbortSignal, delta: (text: string) => void, options?: { continuation: boolean; maxOutputTokens?: number }): Promise<Completion>
}
export type ToolContext = { cwd: string; logDirectory: string; signal: AbortSignal; sessionId?: string; taskId?: string; callId?: string }
export type ToolResult = { ok: boolean; output: unknown; artifacts?: string[]; media?: MediaReference[]; unknown?: boolean; executionEnded?: boolean; unresolvedCallId?: string }
export interface Tool {
  name: string
  description: string
  effect: 'read' | 'write' | 'external'
  inputSchema: Record<string, unknown>
  validate(args: unknown): unknown
  preflight?(args: unknown, context: ToolContext): void | Promise<void>
  execute(args: unknown, context: ToolContext): Promise<ToolResult>
  inspect?(args: unknown, context: ToolContext): Promise<ToolResult>
}
export type Event = { type: string; sessionId: string; taskId?: string; time: string; data: Record<string, unknown> }
// Only local adapters may assert this before any mutation/remote dispatch.
export class ToolPreconditionError extends Error {}
export type TaskStatus = 'running' | 'completed' | 'waiting' | 'stopped' | 'interrupted' | 'blocked' | 'failed'

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
