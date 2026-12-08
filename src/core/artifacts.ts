import path from 'node:path'
import { fileProof } from '../tools/files.ts'
import { Ledger } from './ledger.ts'

export type Artifact = { path: string; bytes: number; sha256: string; callId: string; observationId: string; sourceTaskId: string }
export async function registerArtifacts(ledger: Ledger, task: string, callId: string, observationId: string, paths: string[], cwd: string) {
  const records = []
  for (const item of [...new Set(paths)]) {
    const proof = await fileProof(path.resolve(cwd, item))
    const artifact: Artifact = { ...proof, callId, observationId, sourceTaskId: task }
    const existing = ledger.records(task, 'artifact').findLast(row => {
      const old = JSON.parse(row.body) as Artifact
      return old.path === proof.path && old.sha256 === proof.sha256 && old.bytes === proof.bytes
    })
    if (existing) { records.push({ id: existing.id, ...JSON.parse(existing.body) as Artifact }); continue }
    const id = ledger.append(task, 'artifact', artifact)
    records.push({ id, ...artifact })
  }
  return records
}
export async function deliveryFiles(ledger: Ledger, session: string, paths: string[], cwd: string) {
  const known = ledger.sessionRecords(session, 'artifact'), artifacts = []
  for (const item of [...new Set(paths)]) {
    const proof = await fileProof(path.resolve(cwd, item))
    const source = known.findLast(row => {
      const saved = JSON.parse(row.body) as Artifact
      return saved.path === proof.path && saved.sha256 === proof.sha256 && saved.bytes === proof.bytes
    })
    if (!source) throw new Error(`Artifact not registered from a real observation, or has changed: ${proof.path}. Use artifact_register after inspecting the real file.`)
    artifacts.push({ ...proof, ref: `record:${source.id}`, ...JSON.parse(source.body) as Artifact })
  }
  return artifacts
}
