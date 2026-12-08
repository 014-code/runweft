import path from 'node:path'
import { dataDirectory, loadConfig, redact, type Config } from './config.ts'
import { Store } from './storage.ts'
import { Registry } from './tools/registry.ts'
import { registerFileTools } from './tools/files.ts'
import { execTool } from './tools/process.ts'
import { registerSkills } from './tools/skills.ts'
import { McpTools } from './tools/mcp.ts'
import { OpenAIProvider } from './providers/openai.ts'
import { ResponsesProvider } from './providers/responses.ts'
import { AccessPolicy } from './permissions.ts'
import { registerMedia } from './tools/media.ts'
import { mkdir } from 'node:fs/promises'
import { Agent } from './core/agent.ts'
import type { Event, Provider } from './contracts.ts'
import { MemorySDK } from './memory-sdk.ts'
import { bindMemorySDK } from './tools/memory-sdk.ts'
import { ManagedExecution } from './execution/runner.ts'
import { RoutedProvider } from './providers/router.ts'
import { registerEnvironment } from './tools/environment.ts'
import { executionRecoveryOptions } from './execution/recovery-options.ts'

export async function createHost(options: { config?: Config; root?: string; cwd?: string; provider?: Provider;
  memoryAdapter?: Pick<MemorySDK, 'invoke' | 'close'>; emit?(event: Event): void; signal?: AbortSignal } = {}) {
  const config = options.config ?? await loadConfig(), root = options.root ?? dataDirectory(), cwd = path.resolve(options.cwd ?? process.cwd())
  const secrets = [config.apiKey ?? '', config.embedding.apiKey ?? '', ...config.mediaRoutes.map(route => route.apiKey ?? ''),
    ...Object.values(config.mcpServers).flatMap(server => 'headers' in server ? Object.values(server.headers ?? {}) : [])]
  const safe = <T>(value: T): T => JSON.parse(redact(JSON.stringify(value), secrets))
  const registry = new Registry(), mcp = new McpTools()
  await mkdir(root, { recursive: true })
  const policy = new AccessPolicy(root, cwd)
  const execution = new ManagedExecution(root, policy)
  registry.managedHome = root
  registry.policy = policy
  registerFileTools(registry); registry.add(execTool)
  registerMedia(registry, config.maxMediaBytes)
  try {
    await registerSkills(registry, [path.join(root, 'skills'), path.join(cwd, '.runweft', 'skills'), ...config.skillDirectories.map(p => path.resolve(cwd, p))],
      { managedRoot: path.join(root, 'skills'), execution, home: root })
    await mcp.connect(config.mcpServers, registry, options.signal)
    const provider = options.provider ?? new RoutedProvider(config, policy)
    const store = new Store(root)
    // Redact before persistence as well as before display. The model never receives the API key.
    const originalMessage = store.message.bind(store), originalEnd = store.endCall.bind(store), originalEvent = store.event.bind(store), originalBegin = store.beginCall.bind(store)
    store.encode = value => JSON.stringify(safe(value))
    store.message = (session, task, message) => originalMessage(session, task, safe(message))
    store.endCall = (id, status, result) => originalEnd(id, status, safe(result))
    store.event = event => originalEvent(safe(event))
    store.beginCall = (task, kind, name, args) => originalBegin(task, kind, name, safe(args))
    const memoryAbort = new AbortController()
    let memoryWork = Promise.resolve(), closing = false
    const agent = new Agent({ store, registry, provider, contextBytes: config.contextBytes, memory: config.memory,
      emit: event => { options.emit?.(safe(event)); if (event.type === 'task.completed') pumpMemory() } })
    registry.contextHints = task => executionRecoveryOptions(agent.ledger, registry, task)
    const sdk = options.memoryAdapter ?? new MemorySDK(root, config, provider, store)
    if (config.memory) bindMemorySDK(registry, store, agent.ledger, agent.memory, sdk)
    registerEnvironment(registry, execution)
    registry.tools.get('exec')!.execute = (args, context) => execution.run(args as import('./execution/runner.ts').Program, context)
    registry.tools.get('exec')!.inspect = (_args, context) => execution.inspect(context)
    registry.tools.get('exec')!.description = 'Run a real program in a versioned private task workspace. Windows x64 uses LPAC and a kill-on-close Job; macOS arm64 uses current-user OS permissions matching source Mac policy. Inputs are snapshotted; changed files publish after original versions and permissions are checked. Node/Python/npm are managed; no provider secrets enter children. Inspect actual receipts and outputs.'
    function pumpMemory() {
      if (!config.memory || closing) return
      memoryWork = memoryWork.then(() => agent.memory.drain({ ledger: agent.ledger, provider,
        signal: options.signal ? AbortSignal.any([options.signal, memoryAbort.signal]) : memoryAbort.signal,
        maxBytes: provider.inputBudgetBytes ?? config.contextBytes,
        emit: (type, data) => options.emit?.(safe({ type, data, time: new Date().toISOString(),
          sessionId: String(data.memorySessionId ?? ''), taskId: data.memoryTaskId ? String(data.memoryTaskId) : undefined }))
      })).catch(error => options.emit?.(safe({ type: 'memory.observation_failed', data: { reason: String(error) }, time: new Date().toISOString(), sessionId: '' })))
    }
    pumpMemory()
    return { store, agent, config, registry, policy, sdk, execution, cwd, async flushMemory() { await memoryWork },
      async close() { closing = true; memoryAbort.abort(); await memoryWork; await agent.close(); await sdk.close(); await mcp.close(); store.close() } }
  } catch (error) { await mcp.close(); throw error }
}
