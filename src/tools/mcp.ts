import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import type { McpServer } from '../config.ts'
import { Registry } from './registry.ts'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { mcpMedia } from './mcp-media.ts'

// Official SDK owns framing, initialization, request IDs and cancellation.
export class McpTools {
  readonly clients: Client[] = []
  async connect(servers: Record<string, McpServer>, registry: Registry, signal?: AbortSignal) {
    for (const [name, server] of Object.entries(servers)) {
      const client = new Client({ name: 'runweft', version: '0.4.0' }, { capabilities: {} })
      this.clients.push(client)
      const transport = 'url' in server
        ? new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers },
          reconnectionOptions: { maxReconnectionDelay: 1000, initialReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1, maxRetries: 0 } })
        : new StdioClientTransport({ command: server.command, args: server.args, env: server.env, stderr: 'ignore' })
      await client.connect(transport, { signal, timeout: 30000 })
      if (!client.getServerCapabilities()?.tools) continue
      let dirty = true, generation = 0, registered: string[] = []
      const refresh = async () => {
      if (!dirty) return
      const atGeneration = generation, staged = new Registry()
      let cursor: string | undefined
      const seen = new Set<string>()
      do {
        const page = await client.listTools(cursor ? { cursor } : {}, { signal, timeout: 30000 })
        for (const tool of page.tools) {
          const validator = new AjvJsonSchemaValidator().getValidator(tool.inputSchema)
          staged.add({ name: `mcp.${name}.${tool.name}`, description: tool.description || tool.name, effect: tool.annotations?.readOnlyHint ? 'read' : 'external',
            inputSchema: tool.inputSchema, validate(args) {
              const result = validator(args)
              if (!result.valid) throw new Error(`MCP arguments invalid: ${result.errorMessage}`)
              return args
            }, async execute(args, context) {
              try {
                const result = await client.callTool({ name: tool.name, arguments: args as Record<string, unknown> }, undefined,
                  { signal: context.signal, timeout: 120000 })
                try { return { ok: !result.isError, ...await mcpMedia(result, context) } }
                catch (error) {
                  return { ok: !result.isError, output: { ...result, content: (Array.isArray(result.content) ? result.content : []).map(block => {
                    if ('data' in block) { const { data: _data, ...metadata } = block; return { ...metadata, dataOmitted: true } }
                    return block
                  }), mediaProjectionError: String(error), note: 'Original MCP result was received; media projection failed. Do not repeat a side-effecting call merely to recover its display.' } }
                }
              } catch {
                return { ok: false, unknown: true, output: { reason: 'MCP call ended without a result. Do not automatically replay it.' } }
              }
            } })
        }
        cursor = page.nextCursor
        if (cursor && seen.has(cursor)) throw new Error(`MCP ${name} returned a repeated pagination cursor`)
        if (cursor) seen.add(cursor)
      } while (cursor)
      for (const name of registered) registry.tools.delete(name)
      for (const tool of staged.tools.values()) registry.add(tool)
      registered = [...staged.tools.keys()]; dirty = generation !== atGeneration
      }
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => { dirty = true; generation++ })
      registry.refreshers.push(refresh)
      await refresh()
    }
  }
  async close() { await Promise.allSettled(this.clients.map(client => client.close())); this.clients.length = 0 }
}
