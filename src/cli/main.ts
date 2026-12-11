#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { createHost } from '../host.ts'
import { Store } from '../storage.ts'
import { dataDirectory, loadConfig, redact } from '../config.ts'
import { errorText, type Event } from '../contracts.ts'
import type { MediaReference } from '../contracts.ts'
import { mediaReference } from '../media.ts'
import { management } from './management.ts'
import { renameSession } from '../sessions.ts'
import path from 'node:path'

const help = `Runweft — standalone terminal agent harness

  runweft                         Interactive terminal conversation
  runweft run "task"               Execute a task
  runweft resume SESSION ["task"]   Open an existing session
  runweft resume SESSION --continue Explicitly continue interrupted work
  runweft resume SESSION --recover  Inspect/reconcile original unknown effects
  runweft sessions                  List saved sessions (no API key required)
  runweft sessions rename ID NAME | export ID FILE | import FILE | delete ID
  runweft memories list | forget ID
  runweft serve                    Start the personal agent server (Docker required)
  runweft server-backup SOURCE DESTINATION | server-restore SOURCE DESTINATION
  runweft permissions show | set FILE.json

Options: --cwd PATH, --session ID, --new-task, --prompt-file PATH, --attach FILE (repeatable), --no-memory, --json, --help, --version
Serve options: --port NUMBER, --address HOST, --server-home PATH, --rotate-token
Configuration: RUNWEFT_API_KEY, RUNWEFT_BASE_URL, RUNWEFT_MODEL
Optional config: ~/.runweft/config.json (or RUNWEFT_HOME/config.json)
Windows programs execute in a private LPAC/Job; macOS follows current-user execution. No login or business backend is used.
`

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    cwd: { type: 'string' }, session: { type: 'string' }, 'prompt-file': { type: 'string' },
    attach: { type: 'string', multiple: true }, 'no-memory': { type: 'boolean' },
    json: { type: 'boolean' }, continue: { type: 'boolean' }, recover: { type: 'boolean' }, 'new-task': { type: 'boolean' }, help: { type: 'boolean' }, version: { type: 'boolean' },
    port: { type: 'string' }, address: { type: 'string' }, 'server-home': { type: 'string' }, 'rotate-token': { type: 'boolean' }
  } })
  if (values.help) { console.log(help); return }
  if (values.version) { console.log('0.4.0'); return }
  const command = positionals[0]
  if (command === 'serve') {
    const port = Number(values.port ?? 8787)
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid server port')
    const { serve } = await import('../server/main.ts')
    await serve({ root: values['server-home'], port, address: values.address, rotate: values['rotate-token'] }); return
  }
  if (command === 'server-backup' || command === 'server-restore') {
    if (positionals.length !== 3) throw new Error(`Usage: runweft ${command} SOURCE DESTINATION`)
    const { backupServer, restoreServer } = await import('../server/backup.ts')
    console.log(JSON.stringify(await (command === 'server-backup' ? backupServer : restoreServer)(positionals[1]!, positionals[2]!)))
    return
  }
  if (await management(positionals, values.cwd ?? process.cwd())) return
  if (command && !['run', 'resume'].includes(command)) throw new Error(`Unknown command: ${command}\n${help}`)
  const config = await loadConfig()
  if (values['no-memory']) config.memory = false
  let controller = new AbortController(), view: { event(event: Event): void; close(): void; requestExit(): void } | undefined, outcome = ''
  const emit = (event: Event) => {
    if (values.json) process.stdout.write(`${JSON.stringify(event)}\n`)
    else if (view) view.event(event)
    else if (event.type === 'task.started') console.error(`Session: ${event.sessionId}`)
    else if (event.type === 'tool.started') console.error(`[${event.data.name}] ${event.data.commentary ?? ''}`)
    else if (event.type.startsWith('task.') && event.data.text) console.log(event.data.text)
    if (['task.completed', 'task.waiting', 'task.stopped', 'task.blocked', 'task.failed'].includes(event.type)) outcome = event.type
  }
  const interrupt = () => controller.abort(new Error('Stopped by user'))
  const terminate = () => { interrupt(); view?.requestExit() }
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate)
  let host: Awaited<ReturnType<typeof createHost>> | undefined
  try {
    const requestedSession = command === 'resume' ? positionals[1] : values.session
    if (command === 'resume' && !requestedSession) throw new Error('resume requires a session ID')
    let cwd = values.cwd
    if (requestedSession) {
      const store = new Store(dataDirectory())
      try { cwd = store.session(requestedSession).cwd } finally { store.close() }
    }
    host = await createHost({ config, cwd, emit, signal: controller.signal })
    let session = requestedSession ?? host.store.createSession(host.cwd)
    let attachments: MediaReference[] = []
    for (const file of values.attach ?? []) attachments.push(await mediaReference(path.resolve(host.cwd, file), 'human_attachment', config.maxMediaBytes, host.policy))
    const prompt = values['prompt-file'] ? await readFile(values['prompt-file'], 'utf8') : positionals.slice(command === 'resume' ? 2 : 1).join(' ')
    if (prompt.trim() || values.continue || values.recover) {
      await host.agent.run(session, prompt || undefined, controller.signal, values.continue, { newTask: values['new-task'], recover: values.recover, attachments, noMemory: values['no-memory'] })
      if (outcome === 'task.completed') await host.flushMemory()
      if (controller.signal.aborted) process.exitCode = 130
      else if (['task.blocked', 'task.failed'].includes(outcome)) process.exitCode = 1
    } else {
      if (!process.stdin.isTTY || !process.stdout.isTTY || values.json) throw new Error('Interactive mode requires a terminal. Use run "task" or resume SESSION --continue.')
      const { createTui } = await import('./tui.ts')
      const tui = createTui(session, async text => {
        if (text.startsWith('/attach ')) {
          const file = text.slice(8).trim().replace(/^"|"$/g, '')
          attachments.push(await mediaReference(path.resolve(host!.cwd, file), 'human_attachment', config.maxMediaBytes, host!.policy))
          tui.append(`Attached: ${file}. Submit your message to send it.`); return
        }
        if (text === '/sessions') { tui.append(JSON.stringify(host!.store.sessions(), null, 2)); return }
        if (text.startsWith('/rename ')) { renameSession(host!.store, session, text.slice(8)); tui.append('Session renamed'); return }
        if (text.startsWith('/session ') || text === '/new') {
          const selected = text === '/new' ? host!.store.createSession(host!.cwd) : text.slice(9).trim()
          const selectedCwd = host!.store.session(selected).cwd
          await host!.close(); host = await createHost({ config, cwd: selectedCwd, emit })
          session = selected; attachments = []; tui.setSession(session, selectedCwd); showHistory(); tui.append(`Opened session ${session}`); return
        }
        controller = new AbortController()
        const selected = attachments; attachments = []
        await host!.agent.run(session, text, controller.signal, false, { attachments: selected, noMemory: values['no-memory'] })
      }, interrupt, undefined, text => host!.agent.supplement(session, text), { model: config.model, cwd: host.cwd })
      view = tui
      const showHistory = () => {
        for (const message of host!.store.messages(session)) {
          if (message.role === 'user') tui.append(`**You**\n\n${message.content}`)
          else if (message.role === 'assistant') {
            try { const action = JSON.parse(message.content); if (action.text) tui.append(action.text) } catch { /* unaccepted candidates are not public history */ }
          }
        }
      }
      showHistory()
      await tui.done
    }
  } finally {
    view?.close(); await host?.close()
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', terminate)
  }
}

main().catch(error => {
  console.error(redact(errorText(error), [process.env.RUNWEFT_API_KEY ?? '', process.env.OPENAI_API_KEY ?? '']))
  process.exitCode = 1
})
