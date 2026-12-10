import path from 'node:path'
import { createHash } from 'node:crypto'
import { MemorySDK } from '../memory-sdk.ts'
import type { Config } from '../config.ts'
import type { ServiceState } from './state.ts'

// Browse the existing engine. Mutation continues through the Agent's sourced human message.
export async function memoryView(state: ServiceState, config: Config, memoryId?: string, lifecycle = 'active') {
  if (!config.memory) return { enabled: false, results: [], total: 0 }
  const session = state.db.prepare('SELECT id FROM sessions ORDER BY created_at LIMIT 1').get()
  if (!session) return { enabled: true, results: [], total: 0 }
  const sdk = new MemorySDK(state.root, config, { complete: async () => { throw new Error('Memory browsing must not call a model') } }, state.store)
  try {
    const result = await sdk.invoke(memoryId ? 'get' : 'list', {
      projectId: createHash('sha256').update(path.resolve(state.root)).digest('hex'),
      ...(memoryId ? { memory_id: memoryId } : { state: lifecycle, limit: 100 }),
    }, { task: 'memory-browser', session: String(session.id), signal: AbortSignal.timeout(30000), emit: () => {} })
    return { enabled: true, ...result }
  } finally { await sdk.close() }
}
