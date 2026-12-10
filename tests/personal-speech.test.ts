import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { SpeechTranscriber } from '../src/server/speech.ts'
import { PersonalService } from '../src/server/service.ts'
import { personalHttp } from '../src/server/http.ts'
import { ConfigSchema } from '../src/config.ts'

test('speech uses bounded, offline Docker with a read-only recording and deletes temporary audio', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rw-speech-')), calls: string[][] = []
  const speech = new SpeechTranscriber(root, 'fixture-image', async args => {
    calls.push(args)
    if (args[0] === 'rm') return ''
    assert.equal(args[args.indexOf('--network') + 1], 'none')
    assert.equal(args[args.indexOf('--memory') + 1], '2g')
    assert.ok(args.includes('--read-only')); assert.ok(!args.includes('-e'))
    const mount = args[args.indexOf('--mount') + 1]!, directory = /source=(.*),target=/.exec(mount)![1]!
    assert.equal((await readFile(path.join(directory, 'input'))).toString(), 'actual recording bytes')
    return JSON.stringify({ text: '明天下午三点提醒我', duration: 3.2, language: 'zh', engine: 'whisper-base' })
  })
  const result = await speech.transcribe(Buffer.from('actual recording bytes'), new AbortController().signal)
  assert.equal(result.text, '明天下午三点提醒我')
  assert.equal(calls.filter(args => args[0] === 'run').length, 1)
  assert.equal(calls.filter(args => args[0] === 'rm').length, 1)
  assert.deepEqual(await readdir(path.join(root, 'speech-tmp')), [])
  await assert.rejects(speech.transcribe(Buffer.alloc(0), new AbortController().signal), /10 MB/)
})

test('cancelled speech removes its container, rejects concurrent transcription and never returns stale text', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rw-speech-stop-')), controller = new AbortController()
  let dispatched!: () => void
  const started = new Promise<void>(resolve => { dispatched = resolve }), calls: string[][] = []
  const speech = new SpeechTranscriber(root, 'fixture', async (args, signal) => {
    calls.push(args)
    if (args[0] === 'rm') return ''
    dispatched()
    return new Promise<string>((_resolve, reject) => signal!.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }))
  })
  const pending = speech.transcribe(Buffer.from('clip'), controller.signal)
  await started
  await assert.rejects(speech.transcribe(Buffer.from('second clip'), new AbortController().signal), /正在处理/)
  controller.abort()
  await assert.rejects(pending, /cancelled/)
  assert.equal(calls.at(-1)![0], 'rm')
  assert.deepEqual(await readdir(path.join(root, 'speech-tmp')), [])
})

test('speech HTTP endpoint requires owner and real session; returning text does not create an Agent task', async () => {
  const service = new PersonalService({ root: await mkdtemp(path.join(os.tmpdir(), 'rw-speech-http-')), config: ConfigSchema.parse({ memory: false }), image: 'unused' })
  const session = randomUUID(); await service.session(session, 'Speech')
  let count = 0
  service.speech.transcribe = async audio => { count++; assert.equal(audio.toString(), 'voice bytes'); return { text: '记个待办', duration: 2, language: 'zh', engine: 'whisper-base' } }
  const token = 'speech-fixture-012345678901234567890', server = personalHttp(service, token)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/sessions`, headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'audio/mp4' }
  try {
    assert.equal((await fetch(`${origin}/${session}/transcriptions`, { method: 'POST', body: 'voice bytes' })).status, 401)
    assert.equal((await fetch(`${origin}/${randomUUID()}/transcriptions`, { method: 'POST', headers, body: 'voice bytes' })).status, 400)
    assert.equal((await fetch(`${origin}/${session}/transcriptions`, { method: 'POST', headers: { ...headers, 'Content-Type': 'text/plain' }, body: 'voice bytes' })).status, 400)
    const response = await fetch(`${origin}/${session}/transcriptions`, { method: 'POST', headers, body: 'voice bytes' })
    assert.equal(response.status, 200); assert.equal((await response.json() as any).text, '记个待办'); assert.equal(count, 1)
    assert.equal(service.state.requests(session).length, 0)
    assert.equal(service.state.store.messageRows(session).length, 0)
  } finally { server.close(); server.closeAllConnections(); await service.close() }
})

test('real offline Whisper container accepts a silent WAV without inventing speech', { skip: process.env.RUNWEFT_DOCKER_TEST !== '1' }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rw-speech-real-')), wav = Buffer.alloc(44 + 32000)
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(32000, 40)
  const speech = new SpeechTranscriber(root, process.env.RUNWEFT_EXEC_IMAGE ?? 'runweft-worker:local')
  const result = await speech.transcribe(wav, new AbortController().signal)
  assert.equal(result.text, ''); assert.equal(result.duration, 1); assert.equal(result.engine, 'whisper-base')
  assert.deepEqual(await readdir(path.join(root, 'speech-tmp')), [])
})
