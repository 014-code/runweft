import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, copyFile, chmod, unlink } from 'node:fs/promises'
import path from 'node:path'
import { fileProof } from '../tools/files.ts'
import { sessionFile } from './files.ts'
import type { ServiceState } from './state.ts'

export async function proposeDelivery(state: ServiceState, session: string, name: string, expected?: { sha256: string; bytes: number }) {
  const cwd = state.store.session(session).cwd, original = await sessionFile(cwd, name), proof = await fileProof(original)
  if (expected && (proof.sha256 !== expected.sha256 || proof.bytes !== expected.bytes)) throw new Error('Verified artifact changed before delivery; inspect and verify the new file')
  const id = createHash('sha256').update(`${session}\0${original}\0${proof.sha256}`).digest('hex')
  const directory = path.join(state.root, 'deliveries'), file = path.join(directory, id)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  let copied = false
  try { await copyFile(original, file, constants.COPYFILE_EXCL); copied = true }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  const snapshot = await fileProof(await sessionFile(directory, id))
  if (snapshot.sha256 !== proof.sha256) {
    if (copied) await unlink(file)
    throw new Error('File changed while creating immutable delivery; propose again')
  }
  if (process.platform !== 'win32') await chmod(file, 0o400)
  state.store.transaction(() => {
    const inserted = state.db.prepare('INSERT OR IGNORE INTO service_deliveries(id,session,file,sha256,bytes,name) VALUES(?,?,?,?,?,?)')
      .run(id, session, file, proof.sha256, proof.bytes, path.basename(original))
    if (inserted.changes) state.store.event({ sessionId: session, taskId: state.store.latestTask(session)?.id, type: 'delivery.pending',
      time: new Date().toISOString(), data: { deliveryId: id, text: `${path.basename(original)} 已准备好，等待你确认交付。` } })
  })
  return { deliveryId: id, status: String(state.db.prepare('SELECT status FROM service_deliveries WHERE id=?').get(id)!.status), sha256: proof.sha256, bytes: proof.bytes }
}
