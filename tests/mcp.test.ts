import { listenHttp } from './http-fixture.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { McpTools } from '../src/tools/mcp.ts'
import { Registry } from '../src/tools/registry.ts'

const context = { cwd: process.cwd(), logDirectory: process.cwd(), signal: new AbortController().signal }
test('real stdio MCP discovery, schema rejection, tool call and shutdown', async () => {
  const connections = new McpTools(), registry = new Registry()
  try {
    await connections.connect({ fixture: { command: process.execPath, args: [path.resolve('tests/fixtures/mcp-server.mjs')] } }, registry)
    const tool = registry.get('mcp.fixture.double')
    assert.throws(() => tool.validate({ value: 'wrong' }), /arguments invalid/)
    const result = await tool.execute(tool.validate({ value: 21 }), context)
    assert.equal(result.ok, true)
    assert.equal((result.output as { content: { text: string }[] }).content[0]!.text, '42')
    const refresh = registry.get('mcp.fixture.refresh_fixture')
    await refresh.execute(refresh.validate({}), context)
    await registry.refresh()
    assert.ok(registry.tools.has('mcp.fixture.newly_added'))
  } finally { await connections.close() }
})

test('real Streamable HTTP MCP discovery and tool call', async () => {
  const active = new Set<McpServer>()
  const http = createServer(async (req, res) => {
    const server = new McpServer({ name: 'http-fixture', version: '1.0.0' })
    server.registerTool('echo', { inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } }, async ({ text }) => ({ content: [{ type: 'text', text }] }))
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    active.add(server)
    res.on('close', () => { void transport.close(); void server.close(); active.delete(server) })
    try {
      let body = ''; for await (const part of req) body += part
      await server.connect(transport)
      await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined)
    } catch { if (!res.headersSent) res.writeHead(500); res.end() }
  })
  await listenHttp(http)
  const connections = new McpTools(), registry = new Registry()
  try {
    await connections.connect({ fixture: { url: `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp` } }, registry)
    const tool = registry.get('mcp.fixture.echo')
    const result = await tool.execute(tool.validate({ text: '真实 HTTP' }), context)
    assert.equal(result.ok, true)
    assert.equal((result.output as { content: { text: string }[] }).content[0]!.text, '真实 HTTP')
  } finally {
    await connections.close(); await Promise.allSettled([...active].map(server => server.close()))
    http.closeAllConnections(); http.close(); await once(http, 'close')
  }
})
