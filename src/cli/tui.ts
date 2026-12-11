import { Container, Editor, Markdown, ProcessTerminal, ScrollView, TuiAltScreen, VStack, matchesKey, truncateToWidth,
  type EditorTheme, type Terminal } from '@earendil-works/pi-tui'
import { publicPreview } from './preview.ts'
import type { Event } from '../contracts.ts'
import { accent, ConversationTurn, DynamicLines, faint, markdownTheme, strong, toolDetail } from './tui-view.ts'

const editorTheme: EditorTheme = { borderColor: faint, selectList: { selectedPrefix: accent, selectedText: strong, description: faint, scrollInfo: faint, noMatch: faint } }
type DisplayOptions = { model?: string; cwd?: string }
export function createTui(session: string, submit: (text: string) => Promise<void>, cancel: () => void,
  terminal: Terminal = new ProcessTerminal(), supplement?: (text: string) => void, options: DisplayOptions = {}) {
  const tui = new TuiAltScreen(terminal, true, undefined, { mouse: true }), transcript = new Container()
  const editor = new Editor(tui, editorTheme, { paddingX: 0 })
  const scroll = new ScrollView(transcript, { primary: true, follow: 'end', scrollbar: 'auto' })
  let busy = false, raw = '', closed = false, exiting = false, expanded = false, status = 'Ready', tokens = 0
  let round: ConversationTurn | undefined, generation = '', resolveDone!: () => void
  const done = new Promise<void>(resolve => { resolveDone = resolve })
  const append = (text: string) => { transcript.addChild(new Markdown(text, 2, 0, markdownTheme)); tui.requestRender() }
  const header = new DynamicLines(width => [
    '  ' + truncateToWidth(strong('Runweft') + faint('  /  ' + (options.model ?? 'personal agent')), Math.max(1, width - 4)),
    '  ' + faint(truncateToWidth(options.cwd ?? `Session ${session}`, Math.max(1, width - 4))), '',
  ])
  const activity = new DynamicLines(width => ['  ' + faint(truncateToWidth(`${busy ? '•' : '·'} ${status}`, Math.max(1, width - 4)))])
  const composer = new DynamicLines(width => {
    const content = editor.render(Math.max(8, width - 6)).slice(1, -1)
    return ['', ...content.map((line, index) => `  ${index === 0 ? accent('›') : ' '} ${line}`), '']
  })
  const footer = new DynamicLines(width => ['  ' + faint(truncateToWidth(
    `${busy ? 'Ctrl+C stop · Enter add guidance' : 'Enter send · Shift+Enter newline'} · Ctrl+O tools · /help${tokens ? ` · ${tokens.toLocaleString()} tokens` : ''}`, Math.max(1, width - 4)))])
  tui.setLayoutRoot(new VStack([
    { component: header, shrink: 0 }, { component: scroll, grow: 1, minSize: 1 },
    { component: activity, shrink: 0 }, { component: composer, shrink: 0 }, { component: footer, shrink: 0 },
  ]))
  tui.setFocus(editor)
  const close = () => { if (!closed) { closed = true; tui.stop(); resolveDone() } }
  editor.onSubmit = text => {
    if (text.trim() === '/exit') { if (busy) { exiting = true; cancel() } else close(); return }
    if (!text.trim()) return
    if (text.trim() === '/help') {
      editor.setText(''); append('**Commands**\n/attach PATH · /sessions · /session ID · /new · /rename NAME · /exit\n\nPageUp / PageDown scroll · Ctrl+O tools · Ctrl+C stops work.'); return
    }
    if (busy) {
      if (supplement) {
        try { supplement(text); editor.setText(''); append(`**Additional guidance**\n${text}`) }
        catch (error) { append(`Guidance rejected: ${String(error)}`) }
      }
      return
    }
    const command = /^\/(attach|sessions|session|new|rename)(?:\s|$)/.test(text)
    editor.setText(''); busy = true; editor.disableSubmit = !supplement; status = 'Working'
    if (!command) { round = new ConversationTurn(text); round.expanded = expanded; transcript.addChild(round); scroll.scrollToEnd() }
    void submit(text).catch(error => append(`Error: ${String(error)}`)).finally(() => {
      busy = false; editor.disableSubmit = false; if (status === 'Working') status = 'Ready'; raw = ''; generation = ''
      if (round) round.preview = ''
      tui.requestRender()
      if (exiting) close()
    })
  }
  tui.addInputListener(data => {
    if (matchesKey(data, 'ctrl+o')) {
      expanded = !expanded
      for (const child of transcript.children) if (child instanceof ConversationTurn) child.expanded = expanded
      tui.requestRender(); return { consume: true }
    }
    if (matchesKey(data, 'ctrl+c')) { if (busy) { status = 'Stopping…'; cancel(); tui.requestRender() } else close(); return { consume: true } }
    return undefined
  })
  tui.start()
  return { done, close, append, setSession(id: string, cwd?: string) {
    session = id; if (cwd !== undefined) options.cwd = cwd
    transcript.clear(); round = undefined; raw = ''; status = 'Ready'; tokens = 0; scroll.scrollToEnd(); tui.requestRender(true)
  }, requestExit() { if (busy) { exiting = true; cancel() } else close() }, event(event: Event) {
    if (closed || event.data.purpose === 'memory_observation') return
    const data = event.data
    if (event.type === 'model.usage') tokens += Number(data.inputTokens ?? 0) + Number(data.outputTokens ?? 0)
    if (event.type === 'model.started') {
      generation = String(data.purpose ?? 'decision'); raw = ''
      if (round) round.preview = ''
      status = generation === 'decision' ? 'Thinking…' : generation === 'verification' ? 'Checking the result…' : 'Preparing context…'
    }
    if (event.type === 'model.recovering') status = `Reconnecting · ${data.message}`
    if (event.type === 'model.delta' && generation === 'decision' && round) { raw += String(data.delta); round.preview = publicPreview(raw) }
    if (event.type === 'tool.started') {
      if (!round) { round = new ConversationTurn(''); transcript.addChild(round) }
      round.preview = ''; round.expanded = expanded
      round.tools.push({ id: String(data.callId), name: String(data.name), description: String(data.commentary ?? ''), status: 'running' })
      status = `Running ${data.name}…`
    }
    if (event.type === 'tool.finished') {
      const row = round?.tools.find(tool => tool.id === String(data.callId))
      if (row) { row.status = data.unknown ? 'unknown' : data.ok ? 'done' : 'failed'; row.detail = toolDetail(data.output) }
      status = data.unknown ? 'Operation needs inspection' : data.ok ? 'Working' : 'Tool returned an error · continuing'
    }
    if (event.type === 'context.compacting' || event.type === 'context.compacted') status = 'Compacting context…'
    if (['task.completed', 'task.waiting', 'task.failed', 'task.stopped', 'task.blocked'].includes(event.type)) {
      if (round) { round.preview = ''; round.answer = String(data.text ?? ''); round.state = event.type.slice(5) }
      else if (data.text) append(String(data.text))
      status = ({ 'task.completed': 'Completed', 'task.waiting': 'Waiting for your reply', 'task.failed': 'Failed', 'task.stopped': 'Stopped', 'task.blocked': 'Needs attention' } as Record<string, string>)[event.type]!
    }
    tui.requestRender()
  } }
}
