// Display only user-facing fields of the unfinished candidate, never raw JSON or
// verification reasoning. Incomplete escape sequences wait for the next chunk.
export function draftText(json: string) {
  let depth = 0, quoted = false, escaped = false, start = -1
  for (let index = 0; index < json.length; index++) {
    const char = json[index]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
      continue
    }
    if (char === '{' || char === '[') depth++
    else if (char === '}' || char === ']') depth--
    else if (char === '"') {
      if (depth === 1 && /^"(?:text|commentary)"\s*:\s*"/.test(json.slice(index))) { start = index; break }
      quoted = true
    }
  }
  const match = start < 0 ? null : /^"(?:text|commentary)"\s*:\s*"/.exec(json.slice(start))
  if (!match) return ''
  let result = ''
  for (let index = start + match[0].length; index < json.length; index++) {
    const char = json[index]!
    if (char === '"') break
    if (char !== '\\') { result += char; continue }
    const escape = json[++index]
    if (!escape) break
    if (escape === 'u') {
      const hex = json.slice(index + 1, index + 5)
      if (!/^[0-9a-f]{4}$/i.test(hex)) break
      result += String.fromCharCode(parseInt(hex, 16)); index += 4
    } else {
      const codes: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '"': '"', '\\': '\\', '/': '/' }
      if (!(escape in codes)) break
      result += codes[escape]
    }
  }
  return result
}
