import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'

const Transcript = z.object({ text: z.string().max(16000), duration: z.number().positive().max(120), language: z.literal('zh'), engine: z.literal('whisper-base') }).strict()
export type SpeechResult = z.infer<typeof Transcript>
export async function runSpeechDocker(args: string[], signal?: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    execFile('docker', args, { signal, windowsHide: true, timeout: 180000, maxBuffer: 128 * 1024 }, (error, stdout) => {
      if (error) reject(new Error(signal?.aborted ? '语音转写已取消' : '语音转写失败，请检查录音及服务端语音运行环境。'))
      else resolve(stdout)
    })
  })
}
export class SpeechTranscriber {
  private busy = false
  private root: string
  private image: string
  private run: typeof runSpeechDocker
  constructor(root: string, image: string, run = runSpeechDocker) { this.root = root; this.image = image; this.run = run }
  async transcribe(audio: Buffer, signal: AbortSignal): Promise<SpeechResult> {
    if (this.busy) throw new Error('语音转写正在处理，请稍后重试。')
    if (!audio.length || audio.length > 10 * 1024 * 1024) throw new Error('录音大小须为 1 字节至 10 MB。')
    signal.throwIfAborted(); this.busy = true
    let directory: string | undefined
    const name = `rw-speech-${randomUUID()}`
    try {
      const cache = path.join(this.root, 'speech-tmp'); await mkdir(cache, { recursive: true, mode: 0o700 })
      directory = await mkdtemp(path.join(cache, 'recording-'))
      await writeFile(path.join(directory, 'input'), audio, { mode: 0o600 })
      const output = await this.run(['run', '--rm', '--name', name, '--network', 'none', '--read-only', '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges', '--pids-limit', '64', '--memory', '2g', '--cpus', '2',
        '--user', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`, '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
        '--mount', `type=bind,source=${directory},target=/audio,readonly`, '--entrypoint', '/opt/runweft-speech/venv/bin/python',
        this.image, '/opt/runweft-speech/transcribe.py', '/audio/input'], signal)
      signal.throwIfAborted()
      return Transcript.parse(JSON.parse(output.trim()))
    } finally {
      await this.run(['rm', '-f', name]).catch(() => {})
      if (directory) await rm(directory, { recursive: true, force: true })
      this.busy = false
    }
  }
}
