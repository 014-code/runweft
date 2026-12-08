import path from 'node:path'
import { z } from 'zod'
import { defineTool, type Registry } from './registry.ts'
import type { ManagedExecution } from '../execution/runner.ts'
import { prepareDependencies } from '../execution/dependencies.ts'
import { ProgramSchema } from '../execution/contract.ts'

export function registerEnvironment(registry: Registry, execution: ManagedExecution) {
  registry.add(defineTool('execution_inspect', 'Discover requirements in the actual managed environment without executing the requested program or importing requested packages. Network configuration is not proof of service health. Missing capability concerns this method only; inspect alternatives.',
    ProgramSchema, async (args, context) => {
      registry.policy?.assertPath(path.resolve(context.cwd, args.cwd ?? '.'))
      return { ok: true, output: await execution.readiness(args, context) }
    }))
  registry.add(defineTool('environment_prepare', 'Install/reuse a versioned dependency environment from an actual lock file. Python needs hash-locked wheels, Node needs package-lock v3 integrity. Windows acquisition uses LPAC/Job; dependencies become read-only after publication. No global pip/npm or machine configuration is modified. Pass returned environmentId to exec/exec_start dependencyEnvironment.',
    z.object({ language: z.enum(['python', 'node']), lockFile: z.string() }).strict(), async (args, context) => {
      try {
        const result = await prepareDependencies(execution, args.language, path.resolve(context.cwd, args.lockFile), context)
        return { ok: true, output: { environmentId: result.id, language: result.language, lockHash: result.lockHash, reused: result.reused, packages: result.packages } }
      } catch (error) {
        const original = (error as { result?: import('../contracts.ts').ToolResult }).result
        if (original) return original
        throw error
      }
    }, 'write'))
  registry.tools.get('environment_prepare')!.inspect = (_args, context) => execution.inspect(context)
}
