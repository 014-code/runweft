import { Container, Editor, Markdown, ProcessTerminal, Text, TuiMainScreen, matchesKey, type MarkdownTheme, type EditorTheme, type Terminal } from '@earendil-works/pi-tui'
import { publicPreview } from './preview.ts'
import type { Event } from '../contracts.ts'

const plain = (text: string) => text
const cyan = (text: string) => `\x1b[36m${text}\x1b[0m`
const dim = (text: string) => `\x1b[2m${text}\x1b[0m`
const theme: MarkdownTheme = { heading: cyan, link: cyan, linkUrl: dim, code: cyan, codeBlock: plain,
  codeBlockBorder: dim, quote: plain, quoteBorder: dim, hr: dim, listBullet: cyan, bold: plain, italic: plain, strikethrough: plain, underline: plain }
const editorTheme: EditorTheme = { borderColor: cyan, selectList: { selectedPrefix: cyan, selectedText: cyan, description: dim, scrollInfo: dim, noMatch: dim } }

export function createTui(session: string, submit: (text: string) => Promise<void>, cancel: () => void, terminal: Terminal = new ProcessTerminal(), supplement?: (text: string) => void) {
  const tui = new TuiMainScreen(terminal, true), transcript = new Container()
  const live = new Markdown('', 1, 0, theme), status = new Text('', 1, 0), editor = new Editor(tui, editorTheme)
  let busy = false, raw = '', closed = false, exiting = false
  let resolveDone: () => void
  const done = new Promise<void>(resolve => { resolveDone = resolve })
  const append = (text: string) => { transcript.addChild(new Markdown(text, 1, 1, theme)); tui.requestRender() }
  const heading = (id: string) => `Runweft  ·  ${id}\nEnter: submit  Shift+Enter: newline  Ctrl+C: stop  /exit: quit\n/attach PATH  /sessions  /session ID  /new  /rename NAME`
  const title = new Text(heading(session), 1, 1)
  tui.addChild(title)
  tui.addChild(transcript); tui.addChild(live); tui.addChild(status); tui.addChild(editor)
  tui.setFocus(editor)
  const close = () => { if (!closed) { closed = true; tui.stop(); resolveDone!() } }
  editor.onSubmit = text => {
    if (text.trim() === '/exit') { if (busy) { exiting = true; cancel() } else close(); return }
    if (!text.trim()) return
    if (busy) {
      if (supplement) {
        try { supplement(text); editor.setText(''); append(`**Supplement**\n\n${text}`) }
        catch (error) { append(`Supplement rejected: ${String(error)}`) }
      }
      return
    }
    editor.setText(''); busy = true; editor.disableSubmit = !supplement; append(`**You**\n\n${text}`)
    void submit(text).catch(error => append(`Error: ${String(error)}`)).finally(() => {
      busy = false; editor.disableSubmit = false; status.setText('Ready'); live.setText(''); tui.requestRender()
      if (exiting) close()
    })
  }
  tui.addInputListener(data => {
    if (matchesKey(data, 'ctrl+c')) { if (busy) cancel(); else close(); return { consume: true } }
    return undefined
  })
  tui.start()
  return { done, close, append, setSession(id: string) {
    transcript.clear(); raw = ''; live.setText(''); status.setText('Ready'); title.setText(heading(id)); tui.requestRender(true)
  }, requestExit() { if (busy) { exiting = true; cancel() } else close() }, event(event: Event) {
    if (closed) return
    if (event.data.purpose === 'memory_observation') return
    if (event.type === 'model.started') { raw = ''; status.setText('Thinking…') }
    if (event.type === 'model.recovering') status.setText(`Model connection recovery: ${event.data.message}`)
    if (event.type === 'model.delta') { raw += String(event.data.delta); live.setText(publicPreview(raw)) }
    if (event.type === 'tool.started') {
      live.setText(''); append(`${event.data.commentary || 'Running tool'}\n\n\`${event.data.name}\``); status.setText(`Running ${event.data.name}…`)
    }
    if (event.type === 'tool.finished') status.setText(`${event.data.name}: ${event.data.ok ? 'completed' : event.data.unknown ? 'unknown effects' : 'failed'}`)
    if (['task.completed', 'task.waiting', 'task.failed', 'task.stopped', 'task.blocked'].includes(event.type)) {
      live.setText(''); append(String(event.data.text)); status.setText(event.type)
    }
    tui.requestRender()
  } }
}
