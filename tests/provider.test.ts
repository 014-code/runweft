import { listenHttp } from './http-fixture.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { OpenAIProvider, sseData } from '../src/providers/openai.ts'
import { ConfigSchema } from '../src/config.ts'
import { publicPreview } from '../src/cli/preview.ts'

test('SSE handles UTF-8 and CRLF boundaries split across network chunks', async () => {
  const bytes = new TextEncoder().encode('data: {"text":"中文"}\r\n\r\ndata: [DONE]\n\n')
  const stream = new ReadableStream<Uint8Array>({ start(controller) {
    for (const byte of bytes) controller.enqueue(new Uint8Array([byte]))
    controller.close()
  } })
  const data = []
  for await (const item of sseData(stream)) data.push(item)
  assert.deepEqual(data, ['{"text":"中文"}', '[DONE]'])
})

test('real HTTP provider streams a decision and records actual nullable usage', async () => {
  const server = createServer(async (req, res) => {
    assert.equal(req.url, '/v1/chat/completions')
    assert.equal(req.headers.authorization, 'Bearer test-only-secret')
    let body = ''; for await (const part of req) body += part
    assert.equal(JSON.parse(body).model, 'test-model')
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"type":"answer",' } }] })}\n\n`)
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '"text":"ok","artifacts":[]}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 15, completion_tokens: 8 } })}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  await listenHttp(server)
  try {
    const address = server.address() as { port: number }
    const provider = new OpenAIProvider(ConfigSchema.parse({ apiKey: 'test-only-secret', model: 'test-model', baseUrl: `http://127.0.0.1:${address.port}/v1` }))
    let output = ''
    const result = await provider.complete([{ role: 'user', content: 'hello' }], new AbortController().signal, delta => output += delta)
    assert.equal(JSON.parse(output).text, 'ok')
    assert.deepEqual(result.usage, { inputTokens: 15, outputTokens: 8 })
  } finally { server.close(); await once(server, 'close') }
})

test('stream without completion evidence is never accepted', async () => {
  const server = createServer((_req, res) => { res.writeHead(200); res.end('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n') })
  await listenHttp(server)
  try {
    const provider = new OpenAIProvider(ConfigSchema.parse({ apiKey: 'test', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}` }))
    await assert.rejects(provider.complete([], new AbortController().signal, () => {}), /without a terminal receipt/)
  } finally { server.close(); await once(server, 'close') }
})

test('public preview does not expose nested tool file text', () => {
  assert.equal(publicPreview('{"type":"tool","args":{"text":"private body"}}'), '')
  assert.equal(publicPreview('{"type":"tool","commentary":"正在生成\\n视频'), '正在生成\n视频')
  assert.equal(publicPreview('{"type":"answer","text":"hello\\u4'), 'hello')
})
