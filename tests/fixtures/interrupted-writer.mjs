import { Store } from '../../src/storage.ts'
const store = new Store(process.argv[2])
const session = store.createSession(process.argv[3])
store.acquire(session)
const task = store.task(session, 'Task whose writer exits before a result')
store.beginCall(task.id, 'tool', 'exec', { program: 'never-replay-this' })
process.stdout.write(session)
// Deliberately bypass normal close/release. The next process must recover the
// persisted intent and stale writer lock without dispatching another operation.
process.exit(0)
