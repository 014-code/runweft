import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { modelCatalog } from './providers/catalog.ts'

const Server = z.union([
  z.object({ command: z.string(), args: z.array(z.string()).default([]), env: z.record(z.string(), z.string()).optional() }),
  z.object({ url: z.url(), headers: z.record(z.string(), z.string()).optional() })
])
const Embedding = z.object({ model: z.string(), dimensions: z.number().int().positive(), protocol: z.enum(['openai', 'ark']), baseUrl: z.url().optional(), apiKey: z.string().optional() })
// Keep provider/model knowledge at the configuration boundary, not in Core.
const modelInputs: Record<string, ('image' | 'audio' | 'video')[]> = {
  'gpt-4.1-mini': ['image'], 'gpt-4.1': ['image'], 'gpt-4.1-nano': ['image'],
  'doubao-seed-2-1-pro-260628': ['image', 'video']
}
export const ConfigSchema = z.object({
  apiKey: z.string().optional(), baseUrl: z.url().default('https://api.openai.com/v1'),
  model: z.string().default('gpt-4.1-mini'), maxOutputTokens: z.number().int().positive().default(8192),
  reasoningEffort: z.enum(['none', 'minimal', 'low', 'medium', 'high']).optional(),
  contextBytes: z.number().int().min(16000).default(180000),
  protocol: z.enum(['chat', 'responses']).default('chat'),
  contextWindow: z.number().int().positive().optional(),
  maxInputTokens: z.number().int().positive().optional(),
  inputTypes: z.array(z.enum(['image', 'audio', 'video'])).optional(),
  mediaTokenReserve: z.number().int().nonnegative().default(8192),
  maxMediaBytes: z.number().int().positive().default(20 * 1024 * 1024),
  memory: z.boolean().default(true),
  embedding: Embedding.optional(),
  mediaRoutes: z.array(z.object({ model: z.string(), protocol: z.enum(['chat', 'responses']).default('chat'), baseUrl: z.url().optional(),
    apiKey: z.string().optional(), inputTypes: z.array(z.enum(['image', 'audio', 'video'])), contextWindow: z.number().int().positive(),
    maxInputTokens: z.number().int().positive(), maxOutputTokens: z.number().int().positive() })).default([]),
  skillDirectories: z.array(z.string()).default([]), mcpServers: z.record(z.string(), Server).default({})
}).transform(value => ({ ...value,
  contextWindow: Math.min(value.contextWindow ?? modelCatalog[value.model]?.window ?? 32768, modelCatalog[value.model]?.window ?? Infinity),
  maxInputTokens: Math.min(value.maxInputTokens ?? modelCatalog[value.model]?.input ?? value.contextWindow ?? 32768, modelCatalog[value.model]?.input ?? Infinity),
  maxOutputTokens: Math.min(value.maxOutputTokens, modelCatalog[value.model]?.output ?? Infinity),
  inputTypes: value.inputTypes ?? modelCatalog[value.model]?.media ?? modelInputs[value.model] ?? [], embedding: value.embedding ??
  (new URL(value.baseUrl).hostname.includes('volces.com') ? { model: 'doubao-embedding-vision-251215', dimensions: 1024, protocol: 'ark' as const }
    : { model: 'text-embedding-3-small', dimensions: 1536, protocol: 'openai' as const }) }))
export type Config = z.infer<typeof ConfigSchema>
export type McpServer = z.infer<typeof Server>
export function dataDirectory() { return path.resolve(process.env.RUNWEFT_HOME || path.join(os.homedir(), '.runweft')) }

export async function loadConfig(): Promise<Config> {
  let file: Record<string, unknown> = {}
  try { file = JSON.parse(await readFile(path.join(dataDirectory(), 'config.json'), 'utf8')) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  return ConfigSchema.parse({ ...file,
    apiKey: process.env.RUNWEFT_API_KEY || process.env.OPENAI_API_KEY || file.apiKey,
    baseUrl: process.env.RUNWEFT_BASE_URL || process.env.OPENAI_BASE_URL || file.baseUrl,
    model: process.env.RUNWEFT_MODEL || file.model
  })
}

export function redact(text: string, secrets: string[]) {
  for (const secret of secrets) if (secret) text = text.split(secret).join('[REDACTED]')
  return text
}
