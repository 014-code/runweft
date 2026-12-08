import type { Registry } from '../tools/registry.ts'
import type { Ledger } from '../core/ledger.ts'
import { digest } from '../core/ledger.ts'

// Decision aid from actual receipts and current adapters; never an executor.
export function executionRecoveryOptions(ledger: Ledger, registry: Registry, task: string) {
  const pending: { ref: string; body: any }[] = []
  const observations = ledger.records(task, 'observation')
  for (const row of observations) {
    const body = JSON.parse(row.body)
    if (!['exec', 'exec_start', 'exec_poll', 'skill_run', 'environment_prepare'].includes(body.name)) continue
    if (body.ok && !body.unknown) {
      if (['running', 'starting'].includes(String(body.output?.status))) continue
      for (let i = pending.length - 1; i >= 0; i--) if (digest({ name: pending[i]!.body.name, args: pending[i]!.body.args }) === digest({ name: body.name, args: body.args })) pending.splice(i, 1)
    } else pending.push({ ref: `record:${row.id}`, body })
  }
  const failed = pending.at(-1)
  if (!failed) return null
  const candidates: { tool: string; next: string }[] = [], original = failed.body
  const add = (name: string, next: string) => { if (registry.tools.has(name)) candidates.push({ tool: name, next }) }
  if (original.unknown) add('operation_inspect', `Inspect exact original call ${original.callId}; do not resubmit it`)
  else {
    add('execution_inspect', 'Compare step requirements against actual command/module discovery; no user body is executed')
    add('environment_prepare', 'Inspect the actual lock and prepare required dependencies; successful installation is not task completion')
    if ([...registry.skillCatalog?.entries.values() ?? []].some(entry => entry.enabled)) add('skill_run', 'Read the current task Skill instructions, then compare requirements and reuse verified Skill resources and original results')
    add('skill_read', 'Read enabled Skill requirements and supporting scripts before choosing a method')
    add('exec', 'Choose a compatible program/parameters based on actual failure and readiness; preserve prior results')
    for (const tool of registry.tools.values()) if (tool.name.startsWith('mcp.')) candidates.push({ tool: tool.name, next: 'Inspect current untrusted description/schema; registration alone does not establish credentials, readiness or service health' })
  }
  return { kind: 'execution_recovery_options', catalogDigest: digest(registry.catalog()), originalObservation: failed.ref,
    originalCallId: original.callId, originalOutcome: original.unknown ? 'unknown' : 'failed',
    subsequentObservationRefs: observations.slice(observations.findIndex(row => `record:${row.id}` === failed.ref) + 1).map(row => `record:${row.id}`),
    requirements: original.args?.requirements ?? null, readiness: original.output?.executionReadiness ?? null, candidates,
    guidance: 'These are registered methods, not permission or proof of capability. One failed environment does not establish whole-machine incapability. Inspect exact errors and requirements; reuse artifact references and original resource IDs. Do not replay successful external work, change only a retry ID, or retire this failure because an unrelated command succeeded. Unknown effects require original evidence and ordinary recovery admission.' }
}
