import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { digest } from './core/ledger.ts'
import type { Tool, ToolContext } from './contracts.ts'

export const PermissionSchema = z.object({
  mode: z.enum(['unrestricted', 'restricted']).default('unrestricted'),
  readRoots: z.array(z.string()).default([]), writeRoots: z.array(z.string()).default([]),
  commands: z.array(z.string()).default([]), externalTools: z.array(z.string()).default([])
}).strict()
export type Permissions = z.infer<typeof PermissionSchema>

// Existing CLI execution is unrestricted. Restricted grants are explicit host
// policy; approving an executable grants its OS capabilities, not a sandbox.
export class AccessPolicy {
  readonly file: string
  readonly cwd: string
  constructor(root: string, cwd: string) { this.file = path.join(root, 'permissions.json'); this.cwd = cwd }
  current(): Permissions { return PermissionSchema.parse(existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {}) }
  revision() { return digest(this.current()) }
  save(value: unknown) {
    const parsed = PermissionSchema.parse(value)
    parsed.readRoots = parsed.readRoots.map(root => this.resolve(root))
    parsed.writeRoots = parsed.writeRoots.map(root => this.resolve(root))
    writeFileSync(this.file, JSON.stringify(parsed, null, 2), { mode: 0o600 })
  }
  resolve(file: string) {
    let candidate = path.resolve(this.cwd, file), tail: string[] = []
    while (!existsSync(candidate)) {
      const parent = path.dirname(candidate)
      if (parent === candidate) throw new Error('Cannot resolve file authority')
      tail.unshift(path.basename(candidate)); candidate = parent
    }
    return path.join(realpathSync(candidate), ...tail)
  }
  assertPath(file: string, write = false) {
    const policy = this.current(), resolved = this.resolve(file)
    if (policy.mode === 'unrestricted') return resolved
    const roots = write ? policy.writeRoots : [...policy.readRoots, ...policy.writeRoots]
    if (!roots.some(root => {
      const relative = path.relative(this.resolve(root), resolved)
      return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`)
    })) throw new Error(`Permission denied for ${write ? 'write' : 'read'}: ${file}`)
    return resolved
  }
  authorize(tool: Tool, args: unknown, context: ToolContext) {
    const policy = this.current()
    if (policy.mode === 'unrestricted') return
    const value = args as Record<string, unknown>
    if (tool.name.startsWith('mcp.') && !policy.externalTools.includes(tool.name)) throw new Error(`External tool is not granted: ${tool.name}`)
    if (['read_file', 'list_dir', 'search', 'read_media'].includes(tool.name)) this.assertPath(String(value.path ?? '.'), false)
    else if (['write_file', 'edit_file'].includes(tool.name)) this.assertPath(String(value.path), true)
    else if (tool.name === 'artifact_register') for (const file of value.paths as string[]) this.assertPath(file)
    else if (['exec', 'exec_start'].includes(tool.name)) {
      const command = String(value.program)
      if (!policy.commands.includes(command)) throw new Error(`Command is not granted: ${command}`)
      this.assertPath(String(value.cwd ?? context.cwd))
    } else if (tool.effect !== 'read' && !['exec_stop', 'memory_observe'].includes(tool.name) && !policy.externalTools.includes(tool.name)) {
      throw new Error(`External tool is not granted: ${tool.name}`)
    }
  }
  canReadRecord(text: string) {
    try {
      const body = JSON.parse(text), output = body.output ?? body.result?.output
      if (['read_file', 'write_file', 'edit_file', 'read_media', 'list_dir', 'search'].includes(body.name)) {
        const file = body.args?.path ?? output?.path ?? output?.selected?.path
        if (file) this.assertPath(file)
        for (const match of output?.matches ?? []) this.assertPath(match.path)
      }
      for (const media of body.media ?? body.result?.media ?? []) this.assertPath(media.path)
      return true
    } catch (error) {
      if (error instanceof SyntaxError) return true
      return false
    }
  }
}
