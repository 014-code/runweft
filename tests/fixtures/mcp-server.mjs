import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
const server = new McpServer({ name: 'runweft-test', version: '1.0.0' })
server.registerTool('double', { description: 'Double a number', inputSchema: { value: z.number() }, annotations: { readOnlyHint: true } },
  async ({ value }) => ({ content: [{ type: 'text', text: String(value * 2) }] }))
let added = false
server.registerTool('refresh_fixture', { inputSchema: {}, annotations: { readOnlyHint: true } }, async () => {
  if (!added) {
    added = true
    server.registerTool('newly_added', { description: 'Appeared after initialization', inputSchema: {}, annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'text', text: 'new-tool-result' }] }))
    server.sendToolListChanged()
  }
  return { content: [{ type: 'text', text: 'catalog updated' }] }
})
await server.connect(new StdioServerTransport())
