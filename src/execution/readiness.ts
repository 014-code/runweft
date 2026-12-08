import type { ToolContext } from '../contracts.ts'
import type { Program, Requirements } from './contract.ts'
import type { ToolResult } from '../contracts.ts'

type Check = { kind: string; name: string; status: 'available' | 'unavailable' | 'unchecked'; basis: string }
export type Readiness = { scope: 'execution_environment'; environmentId: string; requirements: Requirements; status: 'ready' | 'blocked' | 'unchecked'; checks: Check[]; probe?: unknown }
export async function probeReadiness(args: Program, context: ToolContext, run: (program: Program, context: ToolContext) => Promise<ToolResult>): Promise<Readiness> {
  const requirements = args.requirements ?? {}, checks: Check[] = []
  const add = (kind: string, name: string, value: boolean | undefined, basis: string) => checks.push({ kind, name, status: value === undefined ? 'unchecked' : value ? 'available' : 'unavailable', basis })
  if (requirements.network) add('network', requirements.network, true, 'executor_configuration_not_service_health')
  if (requirements.childProcesses) add('child_processes', 'child_processes', true, 'executor_configuration')
  const commands = [...new Set([...(requirements.commands ?? []), ...( /^[\w.-]+$/.test(args.program) ? [args.program] : [])])]
  let probe: unknown
  if (commands.length || requirements.pythonModules?.length) {
    // Discovery only: requested packages and executables are never imported/run.
    const code = `import importlib.util,shutil,json,sys,os;sys.path.insert(0,sys.argv[1]) if sys.argv[1:] else None;names=${JSON.stringify(requirements.pythonModules ?? [])};commands=${JSON.stringify(commands)};print(json.dumps({'modules':{name:importlib.util.find_spec(name) is not None for name in names},'commands':{name:name in json.loads(os.environ.get('RUNWEFT_COMMAND_INVENTORY','[]')) or shutil.which(name) is not None for name in commands}}))`
    const result = await run({ program: 'python', args: ['-c', code], cwd: args.cwd, dependencyEnvironment: args.dependencyEnvironment, timeoutMs: 30000 }, context)
    probe = { ok: result.ok, output: result.output }
    let data: any
    try { if (result.ok) data = JSON.parse(String((result.output as any).stdout)) } catch {}
    for (const name of requirements.pythonModules ?? []) add('python_module', name, data?.modules?.[name], data ? 'runtime_discovery' : 'not_probed')
    for (const name of commands) add('command', name, data?.commands?.[name], data ? 'runtime_discovery' : 'not_probed')
  }
  return { scope: 'execution_environment', environmentId: `native:${process.platform}`, requirements, checks, ...(probe ? { probe } : {}),
    status: checks.some(c => c.status === 'unavailable') ? 'blocked' : checks.some(c => c.status === 'unchecked') ? 'unchecked' : 'ready' }
}
