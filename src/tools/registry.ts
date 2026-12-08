import { z } from 'zod'
import type { Tool, ToolContext, ToolResult } from '../contracts.ts'
import type { AccessPolicy } from '../permissions.ts'
import { ToolPreconditionError } from '../contracts.ts'
import type { SkillCatalog } from './skill-catalog.ts'
import { digest } from '../core/ledger.ts'

export function defineTool<T extends z.ZodType>(name: string, description: string, schema: T,
  run: (args: z.output<T>, context: ToolContext) => Promise<ToolResult>, effect: Tool['effect'] = 'read'): Tool {
  return { name, description, effect, inputSchema: z.toJSONSchema(schema) as Record<string, unknown>,
    validate: args => schema.parse(args), execute: (args, context) => run(schema.parse(args), context) }
}
export class Registry {
  policy?: AccessPolicy
  managedHome?: string
  skillCatalog?: SkillCatalog
  contextHints?: (task: string, session: string) => unknown
  private readonly wrappers = new WeakMap<Tool, Tool>()
  readonly tools = new Map<string, Tool>()
  readonly refreshers: (() => Promise<void>)[] = []
  async refresh() { for (const refresh of this.refreshers) await refresh() }
  add(tool: Tool) {
    if (this.tools.has(tool.name)) throw new Error(`Duplicate tool: ${tool.name}`)
    this.tools.set(tool.name, tool)
  }
  get(name: string) {
    const tool = this.tools.get(name)
    if (!tool) throw new Error(`Unknown tool: ${name}`)
    if (!this.policy) return tool
    const existing = this.wrappers.get(tool)
    if (existing) return existing
    const registry = this
    // Forward mutations as well as reads: callers historically configure
    // inspectors through registry.get(name), and the catalog owns that tool.
    const wrapped = new Proxy(tool, { get(target, property, receiver) {
      if (property === 'execute') return async (args: unknown, context: ToolContext) => {
        try { registry.policy?.authorize(target, args, context) }
        catch (error) { throw new ToolPreconditionError(String(error)) }
        return target.execute(args, context)
      }
      if (property === 'inspect' && target.inspect) return async (args: unknown, context: ToolContext) => {
        if (name === 'write_file') registry.policy?.assertPath(String((args as { path: string }).path))
        else registry.policy?.authorize(target, args, context)
        return target.inspect!(args, context)
      }
      return Reflect.get(target, property, receiver)
    } })
    this.wrappers.set(tool, wrapped)
    return wrapped
  }
  catalog() { const permissionRevision = this.policy?.revision()
    const skillRevision = this.skillCatalog ? digest([...this.skillCatalog.entries.values()].map(({ name, description, document, enabled }) => ({ name, description, document, enabled }))) : undefined
    return [...this.tools.values()].map(({ name, description, inputSchema, effect }) => ({ name, description, inputSchema, effect,
      ...(permissionRevision ? { permissionRevision } : {}), ...(skillRevision ? { skillRevision } : {}) })) }
}
