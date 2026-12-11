import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import type { Terminal as Surface, ProgramStatus } from '@earendil-works/pi-tui'
import { createTui } from '../src/cli/tui.ts'
const { Terminal: Xterm } = createRequire(import.meta.url)('@xterm/headless') as typeof import('@xterm/headless')

class VirtualTerminal implements Surface {
  readonly screen = new Xterm({ cols: 80, rows: 24, allowProposedApi: true })
  input: (data: string) => void = () => {}
  resize: () => void = () => {}
  started = false
  columns = 80
  rows = 24
  kittyProtocolActive = false
  start(input: (data: string) => void, resize: () => void) { this.input = input; this.resize = resize; this.started = true }
  stop() { this.started = false }
  async drainInput() {}
  write(data: string) { this.screen.write(data) }
  moveBy(lines: number) { this.write(`\x1b[${Math.abs(lines)}${lines >= 0 ? 'B' : 'A'}`) }
  hideCursor() { this.write('\x1b[?25l') }
  showCursor() { this.write('\x1b[?25h') }
  clearLine() { this.write('\x1b[2K') }
  clearFromCursor() { this.write('\x1b[J') }
  clearScreen() { this.write('\x1b[2J') }
  setTitle(_title: string) {}
  setProgress(_active: boolean) {}
  setProgramStatus(_status: ProgramStatus) {}
  async flush() { await delay(60); await new Promise<void>(resolve => this.screen.write('', resolve)) }
  text() {
    const buffer = this.screen.buffer.active
    return Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true) ?? '').join('\n')
  }
}

test('actual pi-tui renders Chinese paste, streaming Markdown, resize and clean shutdown in xterm', async () => {
  const terminal = new VirtualTerminal()
  let submitted = '', cancelled = false
  const ui = createTui('test-session', async text => { submitted = text }, () => { cancelled = true }, terminal)
  try {
    terminal.input('\x1b[200~你好，世界\n第二行\x1b[201~')
    await terminal.flush()
    assert.ok(terminal.text().includes('你好，世界'))
    terminal.input('\r')
    await terminal.flush()
    assert.equal(submitted, '你好，世界\n第二行')
    const emit = (type: string, data: Record<string, unknown>) => ui.event({ type, sessionId: 'test-session', time: new Date().toISOString(), data })
    emit('model.started', {})
    emit('model.delta', { delta: '{"type":"answer","text":"**流式中文**' })
    await terminal.flush()
    assert.ok(terminal.text().includes('流式中文'))
    terminal.columns = 46; terminal.rows = 18; terminal.screen.resize(46, 18); terminal.resize()
    emit('task.completed', { text: '已完成\n\n- 第一项\n- 第二项' })
    await terminal.flush()
    assert.ok(terminal.text().includes('已完成'))
    ui.setSession('reopened-session')
    await terminal.flush()
    assert.ok(terminal.text().includes('reopened-session'))
    const buffer = terminal.screen.buffer.active
    const visible = Array.from({ length: terminal.rows }, (_, i) => buffer.getLine(buffer.viewportY + i)?.translateToString(true) ?? '').join('\n')
    assert.ok(!visible.includes('第一项'))
    terminal.input('\x03')
    await ui.done
    assert.equal(terminal.started, false)
    assert.equal(cancelled, false)
  } finally { ui.close(); terminal.screen.dispose() }
})

test('fixed composer survives live updates; tool history expands and accepted text replaces its draft', async () => {
  const terminal = new VirtualTerminal()
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  const ui = createTui('compact-session', () => pending, () => {}, terminal)
  const emit = (type: string, data: Record<string, unknown>) => ui.event({ type, sessionId: 'compact-session', time: new Date().toISOString(), data })
  try {
    terminal.input('\x1b[200~Make a report\x1b[201~'); terminal.input('\r'); await terminal.flush()
    emit('model.started', { purpose: 'decision' }); emit('model.delta', { delta: '{"text":"Working draft"' }); await terminal.flush()
    assert.equal(terminal.text().split('Working draft').length - 1, 1)
    emit('tool.started', { callId: 'a', name: 'exec', commentary: 'Run the original command' })
    emit('tool.finished', { callId: 'a', name: 'exec', ok: false, output: { error: 'Invalid invocation: use --correct' } })
    emit('tool.started', { callId: 'b', name: 'read_file', commentary: 'Check the generated file' })
    emit('tool.finished', { callId: 'b', name: 'read_file', ok: true })
    await terminal.flush()
    assert.ok(!terminal.text().includes('Working draft'))
    assert.ok(!terminal.text().includes('Run the original command'))
    assert.ok(terminal.text().includes('2 tool calls'))
    terminal.input('\x0f'); await terminal.flush()
    assert.ok(terminal.text().includes('Invalid invocation: use --correct'))
    emit('model.started', { purpose: 'verification' }); emit('model.delta', { delta: '{"text":"Private verification"}' })
    emit('task.completed', { text: 'Verified report: total 240' }); finish(); await terminal.flush()
    assert.ok(!terminal.text().includes('Private verification'))
    assert.equal(terminal.text().split('Verified report: total 240').length - 1, 1)
    assert.ok(terminal.text().includes('Enter send'))
    assert.ok(!terminal.text().includes('────'))
    terminal.input('\x1b[200~/exit\x1b[201~'); terminal.input('\r'); await ui.done
  } finally { finish(); ui.close(); terminal.screen.dispose() }
})

test('busy input remains supplemental, cancellation is explicit and quitting restores the terminal', async () => {
  const terminal = new VirtualTerminal(); let finish!: () => void, cancellations = 0
  const additions: string[] = [], pending = new Promise<void>(resolve => { finish = resolve })
  const ui = createTui('stop-session', () => pending, () => { cancellations++ }, terminal, text => additions.push(text))
  try {
    terminal.input('\x1b[200~Start\x1b[201~'); terminal.input('\r'); await terminal.flush()
    terminal.input('\x1b[200~Keep the source files\x1b[201~'); terminal.input('\r'); await terminal.flush()
    assert.deepEqual(additions, ['Keep the source files'])
    terminal.input('\x03'); await terminal.flush(); assert.equal(cancellations, 1); assert.equal(terminal.started, true)
    terminal.input('\x1b[200~/exit\x1b[201~'); terminal.input('\r'); finish(); await ui.done
    assert.equal(cancellations, 2); assert.equal(terminal.started, false)
  } finally { finish(); ui.close(); terminal.screen.dispose() }
})
