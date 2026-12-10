import { DatabaseSync } from 'node:sqlite'
import { lstat, readdir, mkdir, copyFile, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { hashFile } from '../execution/assets.ts'

type Manifest = { version: 1; source: string; files: Record<string, string> }
async function files(root: string, directory = root, result: string[] = []) {
  for (const item of await readdir(directory)) {
    const file = path.join(directory, item), stat = await lstat(file)
    if (stat.isSymbolicLink()) throw new Error('Backup refuses symbolic links')
    if (stat.isDirectory()) await files(root, file, result)
    else if (stat.isFile()) result.push(path.relative(root, file))
  }
  return result
}
function separate(source: string, destination: string) {
  const relative = path.relative(source, destination)
  if (!relative || !relative.startsWith('..') && !path.isAbsolute(relative)) throw new Error('Backup destination must be outside the data home')
}
async function verify(root: string, manifest: Manifest) {
  for (const [relative, hash] of Object.entries(manifest.files)) {
    const file = path.resolve(root, relative), rel = path.relative(root, file)
    if (path.isAbsolute(rel) || rel.startsWith('..')) throw new Error('Backup path escapes root')
    if (await hashFile(file) !== hash) throw new Error(`Backup checksum mismatch: ${relative}`)
  }
}
async function createRestoreDirectory(destination: string) {
  try { await mkdir(destination, { recursive: false, mode: 0o700 }) }
  catch (error) {
    if (process.platform === 'linux' && /^\/mnt\/[a-z]\//.test(destination) && (error as NodeJS.ErrnoException).code === 'EEXIST') {
      try { await lstat(destination) }
      catch (lookup) {
        if ((lookup as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('WSL cannot resolve the restore directory consistently after a Windows-side rename. Preserve the backup and retained original; perform data-home renames and restore inside WSL. No existing state was overwritten.', { cause: error })
        throw lookup
      }
    }
    throw error
  }
}
export async function backupServer(source: string, destination: string) {
  source = path.resolve(source); destination = path.resolve(destination); separate(source, destination)
  const owner = new DatabaseSync(path.join(source, 'service-owner.sqlite3'))
  try {
    try { owner.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE') } catch { throw new Error('Stop the service before backup') }
    const db = new DatabaseSync(path.join(source, 'sessions.sqlite3'))
    try {
      const hasRecords = db.prepare("SELECT name FROM sqlite_master WHERE name='runtime_records'").get()
      const unresolved = hasRecords ? "AND NOT EXISTS (SELECT 1 FROM runtime_records r WHERE r.kind='resolution' AND json_extract(r.body,'$.callId')=calls.id)" : ''
      if (db.prepare(`SELECT id FROM calls WHERE status='running' OR (status='unknown' ${unresolved}) LIMIT 1`).get()) throw new Error('Resolve active/unknown calls before cold backup; detached workers may still be running')
      if (db.prepare('PRAGMA integrity_check').get()!.integrity_check !== 'ok') throw new Error('Source database integrity check failed')
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } finally { db.close() }
    await mkdir(destination, { recursive: false, mode: 0o700 })
    const manifest: Manifest = { version: 1, source, files: {} }
    for (const relative of await files(source)) {
      if (relative.startsWith('service-owner.sqlite3')) continue
      const input = path.join(source, relative), output = path.join(destination, relative)
      const before = await hashFile(input)
      await mkdir(path.dirname(output), { recursive: true, mode: 0o700 }); await copyFile(input, output)
      if (await hashFile(input) !== before || await hashFile(output) !== before) throw new Error(`Source changed during backup: ${relative}`)
      manifest.files[relative] = before
    }
    await writeFile(path.join(destination, 'backup-manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 })
    return { destination, files: Object.keys(manifest.files).length }
  } finally { owner.close() }
}
export async function restoreServer(backup: string, destination: string) {
  backup = path.resolve(backup); destination = path.resolve(destination); separate(backup, destination)
  const manifest = JSON.parse(await readFile(path.join(backup, 'backup-manifest.json'), 'utf8')) as Manifest
  if (manifest.version !== 1 || destination !== manifest.source) throw new Error('Restore must use the original absolute data-home path; execution identity must not be remapped')
  await verify(backup, manifest)
  // Never merge a backup into existing state or overwrite an active installation.
  await createRestoreDirectory(destination)
  for (const relative of Object.keys(manifest.files)) {
    const output = path.join(destination, relative)
    await mkdir(path.dirname(output), { recursive: true, mode: 0o700 }); await copyFile(path.join(backup, relative), output)
  }
  await verify(destination, manifest)
  const db = new DatabaseSync(path.join(destination, 'sessions.sqlite3'), { readOnly: true })
  try { if (db.prepare('PRAGMA integrity_check').get()!.integrity_check !== 'ok') throw new Error('Restored database integrity check failed') } finally { db.close() }
  return { destination, files: Object.keys(manifest.files).length }
}
