// Extract only top-level public commentary/text from an incomplete JSON stream.
// Nested tool arguments are never displayed as the assistant's public answer.
export function publicPreview(json: string): string {
  let depth = 0, i = 0
  while (i < json.length) {
    const char = json[i++]
    if (char === '{' || char === '[') { depth++; continue }
    if (char === '}' || char === ']') { depth--; continue }
    if (char !== '"') continue
    const start = i - 1
    while (i < json.length) {
      if (json[i] === '\\') { i += 2; continue }
      if (json[i++] === '"') break
    }
    if (depth !== 1) continue
    let key: unknown
    try { key = JSON.parse(json.slice(start, i)) } catch { return '' }
    if (key !== 'commentary' && key !== 'text') continue
    let next = i
    while (/\s/.test(json[next] ?? '') && next < json.length) next++
    if (json[next++] !== ':') continue
    while (/\s/.test(json[next] ?? '') && next < json.length) next++
    if (json[next++] !== '"') continue
    const valueStart = next
    while (next < json.length) {
      if (json[next] === '\\') { next += 2; continue }
      if (json[next] === '"') break
      next++
    }
    let body = json.slice(valueStart, Math.min(next, json.length))
    if (body.endsWith('\\')) body = body.slice(0, -1)
    body = body.replace(/\\u[0-9a-fA-F]{0,3}$/, '')
    try { return JSON.parse(`"${body}"`) as string } catch { return '' }
  }
  return ''
}
