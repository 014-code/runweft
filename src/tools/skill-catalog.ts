import { readdir, readFile, realpath, lstat, mkdir, writeFile, rename, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { parseDocument } from 'yaml'
import { z } from 'zod'
import type { AccessPolicy } from '../permissions.ts'
import type { SkillResource } from '../execution/resources.ts'
import { copyVerifiedTree } from '../execution/resources.ts'
import { hashFile } from '../execution/assets.ts'
import { SkillNameSchema } from '../execution/contract.ts'

export const SkillName = SkillNameSchema
export function relativeFile(value: string) {
  if (!value || value.includes('\\') || value.includes(':') || value.startsWith('/') || value.split('/').some(p => ['.', '..', ''].includes(p))) throw new Error('Invalid relative Skill path: escapes or malformed path')
  return value
}
export function skillMetadata(document: string, name: string) {
  SkillName.parse(name)
  const match = document.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!match) throw new Error('Skill lacks YAML frontmatter')
  const yaml = parseDocument(match[1]!, { uniqueKeys: true })
  if (yaml.errors.length) throw new Error('Invalid Skill YAML')
  const metadata = z.object({ name: SkillName, description: z.string().min(1) }).parse(yaml.toJS())
  if (metadata.name !== name) throw new Error('Skill name must match directory')
  return metadata
}
export class SkillCatalog {
  readonly entries = new Map<string, { name: string; description: string; directory: string; document: string; enabled: boolean }>()
  readonly loaded = new Set<string>()
  private readonly loadedScopes = new Map<string, Set<string>>()
  loadedIn(scope = 'host') { return this.loadedScopes.get(scope) ?? new Set<string>() }
  private invalidate(name: string) { this.loaded.delete(name); for (const names of this.loadedScopes.values()) names.delete(name) }
  readonly directories: string[]; readonly managedRoot?: string; readonly policy?: AccessPolicy
  constructor(directories: string[], managedRoot?: string, policy?: AccessPolicy) { this.directories = directories; this.managedRoot = managedRoot; this.policy = policy }
  private async state(): Promise<Record<string, boolean>> {
    const file = this.managedRoot && path.join(this.managedRoot, '.enabled.json')
    return file && existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : {}
  }
  async refresh() {
    const next = new Map<string, any>(), enabled = await this.state()
    for (const directory of this.directories) {
      if (!existsSync(directory)) continue
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.')) continue
        const root = path.join(directory, entry.name)
        if (!existsSync(path.join(root, 'SKILL.md'))) continue
        this.policy?.assertPath(root)
        const document = await readFile(path.join(root, 'SKILL.md'), 'utf8'), metadata = skillMetadata(document, entry.name)
        if (next.has(metadata.name)) throw new Error(`Duplicate Skill: ${metadata.name}`)
        next.set(metadata.name, { ...metadata, directory: await realpath(root), document, enabled: enabled[metadata.name] !== false })
      }
    }
    for (const [name, old] of this.entries) if (!next.has(name) || next.get(name).document !== old.document || next.get(name).enabled !== old.enabled) this.invalidate(name)
    this.entries.clear(); for (const [name, entry] of next) this.entries.set(name, entry)
    return [...next.values()].map(({ name, description, enabled }) => ({ name, description, enabled }))
  }
  entry(name: string, disabled = false) {
    const entry = this.entries.get(name)
    if (!entry || !disabled && !entry.enabled) throw new Error('Skill not found or disabled')
    return entry
  }
  async read(name: string, file = 'SKILL.md', scope = 'host') {
    const entry = this.entry(name), full = await realpath(path.join(entry.directory, relativeFile(file)))
    if (path.relative(entry.directory, full).startsWith('..')) throw new Error('Skill file escapes directory')
    this.policy?.assertPath(full)
    const text = await readFile(full, 'utf8')
    if (text.length > 100000) throw new Error('Skill text too large; use bounded file inspection')
    if (file === 'SKILL.md') {
      this.loaded.add(name)
      const names = this.loadedScopes.get(scope) ?? new Set<string>(); names.add(name); this.loadedScopes.set(scope, names)
    }
    return { name, directory: entry.directory, file, text }
  }
  async resource(name: string, requireLoaded = false, scope = 'host'): Promise<SkillResource> {
    const entry = this.entry(name, !requireLoaded)
    if (requireLoaded && !this.loadedIn(scope).has(name)) throw new Error(`Read Skill instructions before execution: ${name}`)
    const files: Record<string, string> = {}; let bytes = 0
    const walk = async (directory: string) => {
      for (const item of await readdir(directory, { withFileTypes: true })) {
        if (['.git', 'node_modules', '__pycache__'].includes(item.name) || item.name === '.env' || item.name.startsWith('.env.')) continue
        const file = path.join(directory, item.name), stat = await lstat(file)
        this.policy?.assertPath(file)
        if (stat.isSymbolicLink() || stat.isFile() && stat.nlink !== 1) throw new Error('Skill resource link rejected')
        if (stat.isDirectory()) await walk(file)
        else if (stat.isFile()) {
          bytes += stat.size
          if (bytes > 50 * 1024 * 1024 || Object.keys(files).length >= 2000) throw new Error('Skill bundle exceeds 50 MiB / 2000 files')
          files[path.relative(entry.directory, file).split(path.sep).join('/')] = await hashFile(file)
        }
      }
    }
    await walk(entry.directory)
    return { name, directory: entry.directory, files }
  }
  private owned(name: string) {
    SkillName.parse(name)
    if (!this.managedRoot) throw new Error('Skill management root unavailable')
    const target = path.join(this.managedRoot, name), existing = this.entries.get(name)
    if (existing && path.resolve(existing.directory) !== path.resolve(target)) throw new Error('External Skill is read-only; import under a different name before editing')
    this.policy?.assertPath(target, true)
    return target
  }
  async save(name: string, document: string, files: Record<string, string> = {}, overwrite = false) {
    skillMetadata(document, name)
    const target = this.owned(name)
    if (existsSync(target) && !overwrite) throw new Error('Skill already exists; explicit overwrite required')
    if (Object.keys(files).length > 2000 || Buffer.byteLength(JSON.stringify(files)) > 50 * 1024 * 1024) throw new Error('Skill bundle exceeds limits')
    const temporary = path.join(this.managedRoot!, `.save-${randomUUID()}`)
    await mkdir(temporary, { recursive: true })
    try {
      for (const [relative, content] of Object.entries({ ...files, 'SKILL.md': document })) {
        const file = path.join(temporary, relativeFile(relative)); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, content)
      }
      const backup = path.join(this.managedRoot!, `.replaced-${randomUUID()}`)
      if (existsSync(target)) await rename(target, backup)
      try { await rename(temporary, target) } catch (error) { if (existsSync(backup)) await rename(backup, target); throw error }
      this.invalidate(name); await this.refresh()
      return { name, saved: true, ...(existsSync(backup) ? { previousDirectory: backup } : {}) }
    } finally { if (existsSync(temporary)) await rm(temporary, { recursive: true, force: true }) }
  }
  async importDirectory(directory: string) {
    this.policy?.assertPath(directory)
    const document = await readFile(path.join(directory, 'SKILL.md'), 'utf8'), parsed = parseDocument(document.replace(/^\uFEFF/, '').split(/\r?\n---/)[0]!.replace(/^---\r?\n/, '')).toJS()
    const name = SkillName.parse(parsed?.name); skillMetadata(document, name)
    const target = this.owned(name)
    if (existsSync(target) || this.entries.has(name)) throw new Error('Skill already exists')
    const source = new SkillCatalog([path.dirname(directory)], undefined, this.policy)
    // Root metadata is authoritative even when the import directory has another name.
    source.entries.set(name, { name, description: '', directory: await realpath(directory), document, enabled: true })
    const resource = await source.resource(name), temporary = path.join(this.managedRoot!, `.import-${randomUUID()}`)
    try { await copyVerifiedTree(resource.directory, temporary, resource.files); await rename(temporary, target) }
    finally { if (existsSync(temporary)) await rm(temporary, { recursive: true, force: true }) }
    await this.refresh(); return { name, imported: true }
  }
  async setEnabled(name: string, enabled: boolean) {
    this.entry(name, true)
    if (!this.managedRoot) throw new Error('Skill management root unavailable')
    const file = path.join(this.managedRoot, '.enabled.json'); this.policy?.assertPath(file, true)
    await mkdir(this.managedRoot, { recursive: true }); await writeFile(file, JSON.stringify({ ...await this.state(), [name]: enabled }))
    this.invalidate(name); return this.refresh()
  }
  async remove(name: string) {
    this.entry(name, true); const target = this.owned(name), archived = path.join(this.managedRoot!, `.removed-${randomUUID()}`)
    await rename(target, archived); this.invalidate(name); await this.refresh()
    return { name, removed: true, archivedDirectory: archived }
  }
}
