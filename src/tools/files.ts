import { readFile, writeFile, readdir, stat, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { defineTool } from './registry.ts'
import type { Registry } from './registry.ts'

export async function fileProof(file: string) {
  const info = await stat(file)
  if (!info.isFile()) throw new Error(`Not a regular file: ${file}`)
  // Incremental hashing avoids loading media artifacts into memory.
  const { createReadStream } = await import('node:fs')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  const after = await stat(file)
  if (after.size !== info.size || after.mtimeMs !== info.mtimeMs || after.ino !== info.ino || after.dev !== info.dev) throw new Error(`File changed during readback: ${file}`)
  return { path: file, bytes: info.size, sha256: hash.digest('hex') }
}
export function registerFileTools(registry: Registry) {
  // Inspectors query the original local target only; they never repeat a write.
  registry.add(defineTool('list_dir', 'List a real directory. Paths are relative to the task cwd unless absolute.',
    z.object({ path: z.string().default('.') }).strict(), async (args, context) => {
      const directory = path.resolve(context.cwd, args.path)
      const entries = await readdir(directory, { withFileTypes: true })
      return { ok: true, output: { path: directory, entries: entries.slice(0, 500).map(e => ({ name: e.name, directory: e.isDirectory(), symlink: e.isSymbolicLink() })), truncated: entries.length > 500 } }
    }))
  registry.add(defineTool('read_file', 'Read a bounded UTF-8 text file slice. offset/limit are characters. Use exec for binary/media inspection.',
    z.object({ path: z.string(), offset: z.number().int().nonnegative().default(0), limit: z.number().int().positive().max(100000).default(20000) }).strict(),
    async (args, context) => {
      const file = path.resolve(context.cwd, args.path)
      if ((await stat(file)).size > 10 * 1024 * 1024) throw new Error('Text file exceeds 10 MiB; use exec for bounded inspection')
      const text = await readFile(file, 'utf8'), end = args.offset + args.limit
      return { ok: true, output: { path: file, text: text.slice(args.offset, end), nextOffset: end < text.length ? end : null } }
    }))
  registry.add(defineTool('write_file', 'Write a UTF-8 file. overwrite=false refuses existing files. Create parent directories as needed.',
    z.object({ path: z.string(), text: z.string(), overwrite: z.boolean().default(false) }).strict(),
    async (args, context) => {
      context.signal.throwIfAborted()
      const file = path.resolve(context.cwd, args.path)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, args.text, { flag: args.overwrite ? 'w' : 'wx' })
      return { ok: true, output: await fileProof(file), artifacts: [file] }
    }, 'write'))
  registry.add(defineTool('edit_file', 'Replace exactly one matching text occurrence in an existing UTF-8 file. Read the file first; preserve unrelated content.',
    z.object({ path: z.string(), oldText: z.string().min(1), newText: z.string() }).strict(), async (args, context) => {
      const file = path.resolve(context.cwd, args.path), text = await readFile(file, 'utf8')
      if (!text.includes(args.oldText) || text.indexOf(args.oldText) !== text.lastIndexOf(args.oldText)) throw new Error('oldText must match exactly once')
      context.signal.throwIfAborted()
      await writeFile(file, text.replace(args.oldText, () => args.newText))
      return { ok: true, output: await fileProof(file), artifacts: [file] }
    }, 'write'))
  registry.add(defineTool('search', 'Search UTF-8 text under a directory for a literal string. Bounded to 100 matches / 2000 files; skips binary-sized files and .git/node_modules.',
    z.object({ path: z.string().default('.'), text: z.string().min(1) }).strict(), async (args, context) => {
      const matches: { path: string; line: number; text: string }[] = [], skipped: string[] = []
      let visited = 0, truncated = false
      async function walk(directory: string) {
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          context.signal.throwIfAborted()
          if (matches.length >= 100 || visited >= 2000) { truncated = true; return }
          if (entry.isSymbolicLink() || ['.git', 'node_modules'].includes(entry.name)) continue
          const file = path.join(directory, entry.name)
          if (entry.isDirectory()) await walk(file)
          else if (entry.isFile()) {
            visited++
            if ((await stat(file)).size > 1024 * 1024) { skipped.push(file); continue }
            const text = await readFile(file, 'utf8')
            if (text.includes('\0')) continue
            for (const [index, line] of text.split('\n').entries()) {
              if (line.includes(args.text)) matches.push({ path: file, line: index + 1, text: line.slice(0, 500) })
              if (matches.length >= 100) { truncated = true; return }
            }
          }
        }
      }
      await walk(path.resolve(context.cwd, args.path))
      return { ok: true, output: { matches, visited, truncated, skipped: skipped.slice(0, 50), coverage: 'bounded literal text search; empty matches do not prove absence' } }
    }))
  registry.tools.get('write_file')!.inspect = async (raw, context) => {
    const args = z.object({ path: z.string(), text: z.string() }).parse(raw), file = path.resolve(context.cwd, args.path)
    const expectedHash = createHash('sha256').update(args.text, 'utf8').digest('hex')
    try {
      const actual = await fileProof(file)
      return { ok: true, executionEnded: true, output: { kind: 'original_local_file_readback', actual, expectedHash,
        matchesOriginalWrite: actual.sha256 === expectedHash, note: 'Readback does not repeat the write; parent directories may remain from the original operation.' } }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return { ok: true, executionEnded: true, output: { kind: 'original_local_file_readback', path: file, exists: false,
        expectedHash, hostErrorCode: 'ENOENT', note: 'No current file at the original target. Parent-directory effects are not inferred.' } }
    }
  }
}
