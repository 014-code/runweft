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
