import { Markdown, Text, truncateToWidth, type Component, type MarkdownTheme } from '@earendil-works/pi-tui'

export const faint = (text: string) => `\x1b[90m${text}\x1b[39m`
export const strong = (text: string) => `\x1b[1m${text}\x1b[22m`
export const accent = (text: string) => `\x1b[36m${text}\x1b[39m`
const plain = (text: string) => text
export const markdownTheme: MarkdownTheme = { heading: strong, link: accent, linkUrl: faint, code: accent, codeBlock: plain,
  codeBlockBorder: faint, quote: plain, quoteBorder: faint, hr: faint, listBullet: plain, bold: strong, italic: plain, strikethrough: plain, underline: plain }
export type ToolRow = { id: string; name: string; description: string; status: 'running' | 'done' | 'failed' | 'unknown'; detail?: string }
const clean = (value: string) => value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\s+/g, ' ').trim()
export function toolDetail(output: unknown) {
  if (!output || typeof output !== 'object') return typeof output === 'string' ? clean(output).slice(0, 300) : ''
  const data = output as Record<string, unknown>
  return clean(String(data.error ?? data.stderr ?? data.stdout ?? data.text ?? '')).slice(0, 300)
}
export class ConversationTurn implements Component {
  tools: ToolRow[] = []
  expanded = false
  preview = ''
  answer = ''
  state = ''
  readonly prompt: string
  constructor(prompt: string) { this.prompt = prompt }
  invalidate() {}
  render(width: number): string[] {
    const inner = Math.max(8, width - 4), lines: string[] = []
    if (this.prompt) lines.push(...new Text(strong('› ') + this.prompt, 2, 0).render(width), '')
    if (this.tools.length) {
      const rows = this.expanded ? this.tools : this.tools.slice(-1)
      for (const row of rows) {
        const icon = ({ running: '•', done: '✓', failed: '!', unknown: '?' })[row.status]
        lines.push('  ' + faint(truncateToWidth(`${icon} ${row.name}  ${row.description}`, inner)))
        if (this.expanded && row.detail) lines.push('    ' + faint(truncateToWidth(row.detail, Math.max(4, inner - 2))))
      }
      if (this.tools.length > 1) lines.push('    ' + faint(`${this.tools.length} tool calls · Ctrl+O ${this.expanded ? 'collapse' : 'expand'}`))
      lines.push('')
    }
    const response = this.answer || this.preview
    if (response) lines.push(...new Markdown(response, 2, 0, markdownTheme).render(width), '')
    if (this.state && !response) lines.push('  ' + faint(this.state), '')
    return lines
  }
}
export class DynamicLines implements Component {
  private draw: (width: number) => string[]
  constructor(draw: (width: number) => string[]) { this.draw = draw }
  invalidate() {}
  render(width: number) { return this.draw(width) }
}
