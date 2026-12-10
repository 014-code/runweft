import { Agent } from '../core/agent.ts'
import { Registry, defineTool } from '../tools/registry.ts'
import { registerFileTools } from '../tools/files.ts'
import { AccessPolicy } from '../permissions.ts'
import { RoutedProvider } from '../providers/router.ts'
import { z } from 'zod'
import path from 'node:path'
import type { Config } from '../config.ts'
import type { Provider, Event } from '../contracts.ts'
import { proposeDelivery } from './deliveries.ts'
import { registerDocker } from './docker.ts'
import type { ServiceState } from './state.ts'
import { registerSkills } from '../tools/skills.ts'
import { McpTools } from '../tools/mcp.ts'
import { MemorySDK } from '../memory-sdk.ts'
import { bindMemorySDK } from '../tools/memory-sdk.ts'
import { createHash } from 'node:crypto'
import { registerReminders, reminderZone } from './reminders.ts'
import { registerTodos } from './todos.ts'
import { registerCalendar, calendarRequests } from './calendar.ts'

export function cloudAgent(state: ServiceState, config: Config, session: string, image: string,
  emit: (event: Event) => void, provider?: Provider, onTaskSelected?: (task: import('../storage.ts').Task) => void) {
  const cwd = state.store.session(session).cwd, registry = new Registry()
  const policy = new AccessPolicy(path.join(state.root, 'policies', session), cwd)
  const workspacePolicy = new AccessPolicy(path.join(state.root, 'policies', session), cwd)
  const skillRoot = path.join(state.root, 'skills'), skillDirectories = [skillRoot, path.join(cwd, '.runweft/skills'), ...config.skillDirectories.map(directory => path.resolve(directory))]
  const mcp = new McpTools()
  // Cloud permissions are in-memory server policy, never loaded from task-writable files.
  workspacePolicy.current = () => ({ mode: 'restricted', readRoots: [cwd], writeRoots: [cwd], commands: [], externalTools: [] })
  policy.current = () => ({ mode: 'restricted', readRoots: [cwd, ...skillDirectories], writeRoots: [cwd, skillRoot], commands: [],
    externalTools: ['delivery_propose', ...[...registry.tools.keys()].filter(name => name.startsWith('mcp.'))] })
  registry.policy = policy
  registerFileTools(registry)
  registerReminders(registry, state, session)
  registerTodos(registry, state, session)
  registerCalendar(registry, state, session)
  registry.contextHints = () => ({ now: new Date().toISOString(), timeZone: reminderZone,
    beijingTime: new Date().toLocaleString('zh-CN', { timeZone: reminderZone, hour12: false }),
    phoneCalendarReceipts: calendarRequests(state, session).filter(row => row.result).slice(0, 5).map(row => ({ id: row.id, status: row.status,
      readbackTool: 'phone_calendar_result', instruction: 'Read this actual receipt as a tool observation before answering. The earlier pending-request observation is not the device result. Do not repeat its mutation.' })) })
  const execution = registerDocker(registry, state.root, image, emit)
  policy.authorize = (tool, args) => {
    const value = args as Record<string, unknown>
    if (['read_file', 'list_dir', 'search', 'write_file', 'edit_file'].includes(tool.name)) workspacePolicy.assertPath(String(value.path ?? '.'), tool.effect !== 'read')
    if (tool.name === 'artifact_register') for (const file of value.paths as string[]) workspacePolicy.assertPath(file)
    if (tool.name.startsWith('mcp.') && !policy.current().externalTools.includes(tool.name)) throw new Error('MCP tool is not configured')
  }
  registry.add(defineTool('delivery_propose', 'Ask the human to release one completed workspace file for mobile preview/download. The exact file hash is bound to approval; returns a pending delivery ID. Do not wait in a command. Explain the result and pending confirmation to the user.',
    z.object({ path: z.string() }).strict(), async (args, context) => {
      return { ok: true, output: await proposeDelivery(state, session, args.path), artifacts: [path.resolve(cwd, args.path)] }
    }, 'write'))
  const selectedProvider = provider ?? new RoutedProvider(config, policy)
  const agent = new Agent({ store: state.store, registry, provider: selectedProvider, contextBytes: config.contextBytes, memory: config.memory, emit, onTaskSelected })
  const sdk = config.memory ? new MemorySDK(state.root, config, selectedProvider, state.store) : undefined
  if (sdk) bindMemorySDK(registry, state.store, agent.ledger, agent.memory, { invoke: (op, fields, context) => sdk.invoke(op,
    { ...fields, projectId: createHash('sha256').update(path.resolve(state.root)).digest('hex') }, context) })
  const close = agent.close.bind(agent)
  agent.close = async () => { await mcp.close(); await sdk?.close(); await close() }
  const prepare = async (signal?: AbortSignal) => {
    registry.managedHome = state.root
    await registerSkills(registry, skillDirectories, { managedRoot: skillRoot, execution, home: state.root })
    await mcp.connect(config.mcpServers, registry, signal)
  }
  const flushMemory = async (signal: AbortSignal) => {
    if (!config.memory) return
    await agent.memory.drain({ ledger: agent.ledger, provider: selectedProvider, signal, maxBytes: config.contextBytes,
      emit: (type, data) => emit({ type, data, sessionId: session, taskId: String(data.memoryTaskId ?? ''), time: new Date().toISOString() }) })
  }
  // The cloud catalog contains only capabilities it can execute. Core's legacy
  // job bookkeeping remains empty; no host-process job tool is exposed.
  for (const name of ['exec_start', 'exec_poll', 'exec_stop']) registry.tools.delete(name)
  return Object.assign(agent, { prepare, flushMemory })
}
