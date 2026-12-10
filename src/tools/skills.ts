import path from 'node:path'
import { z } from 'zod'
import { defineTool, type Registry } from './registry.ts'
import { SkillCatalog, SkillName, relativeFile } from './skill-catalog.ts'
import { exportSkill, importArchive } from './skill-archives.ts'
import { ProgramSchema } from '../execution/contract.ts'
import type { ManagedExecution } from '../execution/runner.ts'
import { ToolPreconditionError } from '../contracts.ts'
import type { ToolContext } from '../contracts.ts'

export const skillScope = (context: Pick<ToolContext, 'sessionId' | 'taskId'>) => context.taskId ? `${context.sessionId}:${context.taskId}` : 'host'

// File-first catalog and one managed installation root; no marketplace/account.
export type SkillExecutor = Pick<ManagedExecution, 'run' | 'inspect' | 'resolveSkills'>
export async function registerSkills(registry: Registry, directories: string[], options: { managedRoot?: string; execution?: SkillExecutor; home?: string } = {}) {
  const catalog = new SkillCatalog(directories, options.managedRoot, registry.policy)
  await catalog.refresh()
  registry.skillCatalog = catalog
  if (options.execution) options.execution.resolveSkills = async (names, context) => {
    await catalog.refresh(); return Promise.all(names.map(name => catalog.resource(name, true, skillScope(context))))
  }
  const list = () => [...catalog.entries.values()].map(({ name, description, enabled }) => ({ name, description, enabled }))
  registry.add(defineTool('skills_list', 'Discover file-based Skills, descriptions and enabled state. Read relevant instructions before execution.', z.object({}).strict(), async () => ({ ok: true, output: list() })))
  registry.add(defineTool('skill_read', 'Read enabled Skill instructions or a supporting UTF-8 file. Supply Skill name in exec.skills or use skill_run; host paths must not be passed directly to isolated scripts.',
    z.object({ name: SkillName, file: z.string().default('SKILL.md') }).strict(), async (args, context) => ({ ok: true, output: await catalog.read(args.name, args.file, skillScope(context)) })))
  registry.add(defineTool('skills_refresh', 'Refresh file-based Skill catalog, enabled state and descriptions. Existing execution receipts remain unchanged.', z.object({}).strict(), async () => ({ ok: true, output: await catalog.refresh() })))
  registry.refreshers.push(async () => { await catalog.refresh() })
  if (!options.managedRoot || !options.execution || !options.home) return list()
  const execution = options.execution, home = options.home
  registry.add(defineTool('skill_save', 'Create/edit a user-managed Skill. Exact YAML name must match. Existing entries need overwrite=true. External source directories are never edited; previous versions are retained locally.',
    z.object({ name: SkillName, document: z.string(), files: z.record(z.string(), z.string()).default({}), overwrite: z.boolean().default(false) }).strict(),
    async args => ({ ok: true, output: await catalog.save(args.name, args.document, args.files, args.overwrite) }), 'write'))
  registry.add(defineTool('skill_import', 'Import one local Skill directory or a ZIP/TAR/runweft JSON bundle into the user Skill root. Reject links/traversal/duplicates; no marketplace or account.',
    z.object({ path: z.string(), archive: z.boolean().default(false) }).strict(), async (args, context) => {
      const source = path.resolve(context.cwd, args.path)
      return { ok: true, output: args.archive ? await importArchive(catalog, source, home, context.signal) : await catalog.importDirectory(source) }
    }, 'write'))
  registry.add(defineTool('skill_export', 'Export a Skill into a new directory or a portable runweft JSON bundle. Never overwrite an existing destination.',
    z.object({ name: SkillName, destination: z.string(), bundle: z.boolean().default(false) }).strict(), async (args, context) =>
      ({ ok: true, output: await exportSkill(catalog, args.name, path.resolve(context.cwd, args.destination), args.bundle) }), 'write'))
  registry.add(defineTool('skill_enabled', 'Enable/disable one Skill in the local catalog. Disabled Skills cannot be loaded or executed; read instructions again after enabling.',
    z.object({ name: SkillName, enabled: z.boolean() }).strict(), async args => ({ ok: true, output: await catalog.setEnabled(args.name, args.enabled) }), 'write'))
  registry.add(defineTool('skill_remove', 'Remove a user-managed Skill from discovery, retaining its previous directory as a local hidden archive. External source directories are not removed.',
    z.object({ name: SkillName }).strict(), async args => ({ ok: true, output: await catalog.remove(args.name) }), 'write'))
  const schema = ProgramSchema.omit({ program: true, skills: true }).extend({ name: SkillName, script: z.string(), runtime: z.enum(['python', 'node']) }).strict()
  registry.add(defineTool('skill_run', 'Execute a previously read Skill script with its verified read-only resources in the SAME managed executor/ledger as exec. RUNWEFT_SKILL_RESOURCES maps Skill names to private directories; working outputs publish normally. Requirements and prior calls are supported.', schema,
    async (args, context) => {
      const script = `@skill/${args.name}/${relativeFile(args.script)}`
      const argv = args.runtime === 'python' ? ['-c', 'import sys,runpy,os;p=sys.argv.pop(1);sys.path.insert(0,os.path.dirname(p));sys.argv[0]=p;runpy.run_path(p,run_name="__main__")', script, ...args.args] : [script, ...args.args]
      const { name, script: _script, runtime, ...executionArgs } = args
      const program = { ...executionArgs, program: runtime, args: argv, skills: [name] }
      try { registry.policy?.authorize({ name: 'exec', effect: 'write' } as any, program, context) }
      catch (error) { throw new ToolPreconditionError(String(error)) }
      return execution.run(program, context)
    }, 'write'))
  registry.tools.get('skill_run')!.preflight = async (args, context) => {
    try { const value = args as z.infer<typeof schema>; relativeFile(value.script); await catalog.resource(value.name, true, skillScope(context))
      registry.policy?.authorize({ name: 'exec', effect: 'write' } as any, { program: value.runtime, cwd: value.cwd }, context) }
    catch (error) { throw new ToolPreconditionError(String(error)) }
  }
  registry.tools.get('skill_run')!.inspect = (_args, context) => execution.inspect(context)
  return list()
}
