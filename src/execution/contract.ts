import { z } from 'zod'

const unique = (values: string[]) => new Set(values).size === values.length
export const SkillNameSchema = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,99}$/u)
export const RequirementsSchema = z.object({
  pythonModules: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/)).max(32).refine(unique).optional(),
  commands: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/)).max(32).refine(unique).optional(),
  network: z.enum(['http', 'websocket', 'socket']).optional(), childProcesses: z.literal(true).optional()
}).strict()
export type Requirements = z.infer<typeof RequirementsSchema>
export const ExecutionFields = {
  dependencyEnvironment: z.string().optional(), requirements: RequirementsSchema.optional(),
  priorCalls: z.array(z.string().min(1)).max(32).refine(unique).default([]),
  requiredPriorCalls: z.array(z.string().min(1)).max(32).refine(unique).default([]),
  skills: z.array(SkillNameSchema).max(32).refine(unique).default([])
}
export const ProgramSchema = z.object({ program: z.string().min(1), args: z.array(z.string()).default([]), ...ExecutionFields,
  cwd: z.string().optional(), timeoutMs: z.number().int().min(100).max(600000).default(120000) }).strict()
export type Program = Omit<z.infer<typeof ProgramSchema>, 'timeoutMs' | 'priorCalls' | 'requiredPriorCalls' | 'skills'> & {
  timeoutMs?: number; priorCalls?: string[]; requiredPriorCalls?: string[]; skills?: string[] }
