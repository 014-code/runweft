import { z } from 'zod'
export const MemoryCandidate = z.object({ ref: z.string(), quote: z.string().min(1).max(4000) }).strict()
