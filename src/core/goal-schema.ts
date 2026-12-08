import { z } from 'zod'
export const GoalSchema = z.object({ description: z.string().min(1), constraints: z.array(z.string()),
  criteria: z.array(z.object({ id: z.string().min(1), description: z.string().min(1) }).strict()).min(1),
  sources: z.array(z.object({ ref: z.string(), quote: z.string().min(1) }).strict()).min(1),
  fileRequirements: z.array(z.object({ extension: z.string().regex(/^[a-z0-9]+$/), minCount: z.number().int().positive() }).strict()).default([]) }).strict()
export type Goal = z.infer<typeof GoalSchema>
