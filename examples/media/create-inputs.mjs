// Deterministic fixtures only. Video composition is intentionally left to the
// agent and its ordinary tools; this script never produces the final MP4.
import { mkdir, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import path from 'node:path'

const root = path.resolve(process.argv[2] || 'demo-media')
await mkdir(root) // Refuse to overwrite an existing workspace.
await mkdir(path.join(root, 'inputs'))
async function ffmpeg(args) {
  await new Promise((resolve, reject) => {
    const process = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    process.stderr.on('data', chunk => stderr += chunk)
    process.on('error', reject)
    process.on('close', code => code === 0 ? resolve() : reject(new Error(stderr)))
  })
}
for (const [index, color, accent] of [[1, '0x142c48', '0x45c7bb'], [2, '0x43283f', '0xffb55a'], [3, '0x173d36', '0x80b5ff']]) {
  await ffmpeg(['-f', 'lavfi', '-i', `color=c=${color}:s=1280x720`, '-vf',
    `drawbox=x=${100 + index * 50}:y=120:w=650:h=350:color=${accent}:t=fill,drawbox=x=800:y=200:w=220:h=220:color=white@0.3:t=8`,
    '-frames:v', '1', path.join(root, 'inputs', `image-${index}.png`)])
}
await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=9:sample_rate=48000',
  '-af', 'volume=0.15,afade=t=in:d=0.4,afade=t=out:st=8.4:d=0.6', path.join(root, 'inputs', 'music.wav')])
await writeFile(path.join(root, 'inputs', 'captions.srt'), '1\n00:00:00,000 --> 00:00:03,000\n从一张图片开始\n\n2\n00:00:03,000 --> 00:00:06,000\n让字幕与声音相遇\n\n3\n00:00:06,000 --> 00:00:09,000\n把想法变成真实作品\n')
await writeFile(path.join(root, 'task.txt'), '使用 inputs 中的三张图片（按编号各3秒）、music.wav 和 captions.srt，通过本机 FFmpeg 合成9秒1280x720、30fps、H.264/AAC的 output/final.mp4，将中文字幕实际烧录到画面底部。不要修改输入文件。用FFprobe和完整解码验证结果，写入output/verification.json，再交付真实文件。')
console.log(`Inputs prepared in ${root}. Now ask Runweft to compose the video.`)
