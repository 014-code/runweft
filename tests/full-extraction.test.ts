import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { ManagedExecution } from '../src/execution/runner.ts'
import { RoutedProvider } from '../src/providers/router.ts'
import { ConfigSchema } from '../src/config.ts'
import { estimateTextTokens } from '../src/providers/capacity.ts'
import { AccessPolicy } from '../src/permissions.ts'

const native = process.platform === 'win32' && process.arch === 'x64'
const home = path.resolve('.local/full-20261208')
const execution = new ManagedExecution(home)
async function fixture() {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'runweft-lpac-'))
  return { cwd, context: { cwd, logDirectory: cwd, signal: new AbortController().signal }, async close() { await rm(cwd, { recursive: true, force: true }) } }
}

test('source mixed-text estimator matches independent ASCII/non-ASCII calculations', () => {
  assert.equal(estimateTextTokens('abc中文'), 1 + 3 + 16)
  assert.equal(estimateTextTokens('abcdef'), 2 + 16)
})
test('known provider ceilings cannot be enlarged; source Ark audio routing is deterministic', () => {
  const config = ConfigSchema.parse({ apiKey: 'fixture', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seed-2-1-pro-260628', contextWindow: 9999999 })
  assert.equal(config.contextWindow, 262144)
  const provider = new RoutedProvider(config)
  provider.prepare([{ role: 'user', content: 'Listen', media: [{ kind: 'audio', mime: 'audio/wav', bytes: 44, path: 'audio.wav', sha256: 'a'.repeat(64), source: 'human' }] }])
  assert.equal(provider.identity!.model, 'doubao-seed-2-0-lite-260428')
  assert.equal(provider.identity!.protocol, 'chat')
  const audioRequest = provider.forRequest([{ role: 'user', content: 'Listen', media: [{ kind: 'audio', mime: 'audio/wav', bytes: 44, path: 'audio.wav', sha256: 'a'.repeat(64), source: 'human' }] }])
  provider.prepare([{ role: 'user', content: 'Text only' }])
  assert.equal(provider.identity!.model, 'doubao-seed-2-1-pro-260628')
  assert.equal(audioRequest.identity!.model, 'doubao-seed-2-0-lite-260428')
  const strict = new RoutedProvider(ConfigSchema.parse({ apiKey: 'fixture', model: 'private-text-only' }))
  assert.throws(() => strict.prepare([{ role: 'user', content: 'Look', media: [{ kind: 'image', mime: 'image/png', bytes: 4, path: 'img.png', sha256: 'b'.repeat(64), source: 'human' }] }]), /No model was dispatched/)
})

test('actual LPAC cannot read/write host secrets, child inherits restrictions, outputs publish with real token receipt', { skip: !native }, async () => {
  const f = await fixture(), outside = path.join(os.tmpdir(), `runweft-outside-${Date.now()}.txt`)
  try {
    await writeFile(outside, 'original host secret')
    await writeFile(path.join(f.cwd, 'remove-me.txt'), 'private snapshot deletion')
    process.env.RUNWEFT_LPAC_SENTINEL = 'secret-must-not-enter-child'
    const code = `const fs=require('fs'),cp=require('child_process');let denied=0;try{fs.readFileSync(${JSON.stringify(outside)})}catch{denied++}try{fs.writeFileSync(${JSON.stringify(outside)},'changed')}catch{denied++}const child=cp.spawnSync(process.execPath,['-e',${JSON.stringify(`try{require('fs').readFileSync(${JSON.stringify(outside)});process.exit(2)}catch{console.log('child-denied')}`)}],{encoding:'utf8'});fs.writeFileSync('receipt.json',JSON.stringify({denied,child:child.stdout,childExit:child.status,secret:process.env.RUNWEFT_LPAC_SENTINEL??null}));console.log('verified')`
    const result = await execution.run({ program: 'node', args: ['-e', code + ';fs.unlinkSync("remove-me.txt")'] }, f.context)
    assert.equal(result.ok, true, JSON.stringify(result.output)); assert.equal((result.output as any).lpac, true)
    const body = JSON.parse(await readFile(path.join(f.cwd, 'receipt.json'), 'utf8'))
    assert.equal(body.denied, 2); assert.equal(body.secret, null); assert.equal(body.childExit, 0); assert.ok(body.child.includes('child-denied'))
    assert.equal(await readFile(outside, 'utf8'), 'original host secret')
    await assert.rejects(readFile(path.join(f.cwd, 'remove-me.txt')), { code: 'ENOENT' })
    assert.deepEqual((result.output as any).deletedPaths, [path.join(f.cwd, 'remove-me.txt')])
    const audit = JSON.parse(await readFile(path.join((result.output as any).attemptRoot, 'control/security.json'), 'utf8'))
    assert.equal(audit.profileDeleted, true); assert.equal(audit.permissionsRevoked, true)
  } finally { delete process.env.RUNWEFT_LPAC_SENTINEL; await rm(outside, { force: true }); await f.close() }
})

test('actual isolated native Python and supplied FFprobe run without host Python/PATH', { skip: !native }, async () => {
  const f = await fixture()
  try {
    const python = await execution.run({ program: 'python', args: ['-c', 'import sys,json,pathlib;pathlib.Path("python.json").write_text(json.dumps({"version":sys.version_info[:2],"isolated":sys.flags.isolated}))'] }, f.context)
    assert.equal(python.ok, true, JSON.stringify(python.output))
    const body = JSON.parse(await readFile(path.join(f.cwd, 'python.json'), 'utf8')); assert.deepEqual(body.version, [3, 12]); assert.equal(body.isolated, 1)
    const ffprobe = await execution.run({ program: 'ffprobe', args: ['-version'] }, f.context)
    assert.equal(ffprobe.ok, true, JSON.stringify(ffprobe.output)); assert.ok((ffprobe.output as any).stdout.includes('ffprobe version'))
  } finally { await f.close() }
})

test('cancelled isolated process preserves unknown effects and revokes its original SID after Job exit', { skip: !native }, async () => {
  const f = await fixture(), abort = new AbortController()
  try {
    const promise = execution.run({ program: 'node', args: ['-e', 'require("fs").writeFileSync("partial.txt","partial");setTimeout(()=>{},100000)'] }, { ...f.context, signal: abort.signal })
    // Wait for the actual Windows host process token receipt rather than a fixed
    // short timer that could stop runtime preparation before process creation.
    let root: string | undefined
    for (let i = 0; i < 300; i++) {
      for (const id of await readdir(path.join(home, 'attempts'))) {
        const candidate = path.join(home, 'attempts', id)
        try { const spec = JSON.parse(await readFile(path.join(candidate, 'control/request.json'), 'utf8'))
          if (spec.sourceCwd === f.cwd && (await readFile(path.join(candidate, 'control/security.json'), 'utf8')).includes('"lpac": true')) root = candidate
        } catch {}
      }
      if (root) break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.ok(root); await new Promise(resolve => setTimeout(resolve, 250)); abort.abort()
    const result = await promise
    assert.equal(result.unknown, true); assert.equal(result.executionEnded, true)
    const audit = JSON.parse(await readFile(path.join(root!, 'control/security.json'), 'utf8'))
    assert.equal(audit.profileDeleted, true); assert.equal(audit.permissionsRevoked, true)
  } finally { abort.abort(); await f.close() }
})

test('runtime version reuses exact files and rejects corruption before another execution', { skip: !native }, async () => {
  const environment = await execution.environments.prepare()
  const same = await execution.environments.prepare(); assert.equal(environment.id, same.id)
  const { validateInventory } = await import('../src/execution/assets.ts')
  const f = await fixture()
  try {
    await writeFile(path.join(f.cwd, 'immutable'), 'changed')
    await assert.rejects(validateInventory(f.cwd, { immutable: '0'.repeat(64) }), /integrity failed/)
  } finally { await f.close() }
})
