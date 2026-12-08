import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dataDirectory, loadConfig } from '../config.ts'
import { Store } from '../storage.ts'
import { deleteSession, exportSession, importSession, renameSession } from '../sessions.ts'
import { AccessPolicy } from '../permissions.ts'
import { MemoryStore } from '../memory.ts'
import { MemorySDK } from '../memory-sdk.ts'
import { RoutedProvider } from '../providers/router.ts'
import { Ledger } from '../core/ledger.ts'
import path from 'node:path'
import { existsSync } from 'node:fs'

export async function management(positionals: string[], cwd: string): Promise<boolean> {
  const [command, operation, id, ...rest] = positionals
  if (!['sessions', 'memories', 'permissions'].includes(command ?? '')) return false
  await mkdir(dataDirectory(), { recursive: true })
  if (command === 'permissions') {
    const policy = new AccessPolicy(dataDirectory(), cwd)
    if (!operation || operation === 'show') console.log(JSON.stringify(policy.current(), null, 2))
    else if (operation === 'set' && id) { policy.save(JSON.parse(await readFile(id, 'utf8'))); console.log(JSON.stringify({ revision: policy.revision() })) }
    else throw new Error('Use permissions show | permissions set FILE.json')
    return true
  }
  const store = new Store(dataDirectory())
  try {
    let result: unknown
    if (command === 'memories') {
      const memory = new MemoryStore(store)
      if (existsSync(path.join(dataDirectory(), 'memory-sdk/data/memory_state.db')) && operation !== 'jobs') {
        const config = await loadConfig(), provider = config.apiKey ? new RoutedProvider(config) : { async complete(): Promise<never> { throw new Error('This memory operation needs your API key; listing does not') } }
        const sdk = new MemorySDK(dataDirectory(), config, provider, store)
        const session = store.createSession(cwd), task = store.task(session, `memories ${operation ?? 'list'} ${id ?? ''}`), ledger = new Ledger(store)
        ledger.initialize(task.id, task.prompt)
        const context = { task: task.id, session, signal: new AbortController().signal,
          emit(type: string, data: Record<string, unknown>) { store.event({ type, data, sessionId: session, taskId: task.id, time: new Date().toISOString() }) } }
        try {
          result = await sdk.invoke(operation === 'forget' ? 'observe' : 'list', operation === 'forget' ? { messages: [{ id: 'cli-request', role: 'user', content: `Please forget the memory with ID ${id}.` }] } : {}, context)
          store.setStatus(task.id, 'completed')
        } finally { await sdk.close() }
      }
      else if (!operation || operation === 'list') result = memory.list()
      else if (operation === 'jobs') result = store.db.prepare('SELECT id,task_id,session_id,status,result FROM memory_jobs ORDER BY rowid DESC LIMIT 100').all()
      else if (operation === 'forget' && id) result = memory.forget(id)
      else throw new Error('Use memories list | memories forget ID; add/update through a conversation with explicit user provenance')
    } else if (!operation || operation === 'list') result = store.sessions()
    else if (operation === 'rename' && id) { renameSession(store, id, rest.join(' ')); result = { renamed: id } }
    else if (operation === 'export' && id && rest[0]) {
      const archive = exportSession(store, id)
      await writeFile(rest[0], JSON.stringify(archive, null, 2), { flag: 'wx', mode: 0o600 }); result = { exported: id, file: rest[0] }
    } else if (operation === 'import' && id) result = { imported: importSession(store, JSON.parse(await readFile(id, 'utf8'))) }
    else if (operation === 'delete' && id) result = deleteSession(store, id)
    else throw new Error('Use sessions list | rename ID NAME | export ID FILE | import FILE | delete ID')
    console.log(JSON.stringify(result, null, 2)); return true
  } finally { store.close() }
}
