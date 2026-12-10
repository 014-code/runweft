# Personal server

Runweft's personal server lets one owner submit tasks from a native mobile app.
The existing Agent remains the decision loop; the server adds durable admission,
serial scheduling, Docker execution, live output and approved file delivery.
The terminal keeps its own host and data home.

## Start

Use Node 24.12+ and Linux x64 with Docker. Run as a non-root user with Docker
access. Prefer a native Linux filesystem for service data.

```sh
npm ci
npm run build
docker build -t runweft-worker:local -f deploy/worker.Dockerfile deploy
export RUNWEFT_API_KEY='your-api-key'
export RUNWEFT_BASE_URL='https://your-provider.example/v1'
export RUNWEFT_MODEL='your-model'
node dist/cli/main.js serve
```

Configure memory/embedding, Skill directories and MCP through the existing
[configuration](usage.md). API keys remain on the server, outside command containers.
Memory mutations use the configured providers and their normal charges.

The default address is `127.0.0.1:8787`; the default data home is
`~/.runweft-server`. First start creates `access-token` there. Read it locally
and enter it in the mobile app, together with your server's HTTPS origin.
Android emulator development can use `http://10.0.2.2:8787`.
`--server-home PATH`, `--port NUMBER` and `--address HOST` select the host settings.
Use the [deployment guide](../deploy/README.md) for systemd, HTTPS and backups.

## A task from start to delivery

1. Open or create a conversation; send the goal and optional files.
2. The service saves the request ID and puts it in the durable queue. Closing the
   app does not stop server work. Reusing the same request ID prevents duplicate admission.
3. Model text streams over SSE. Committed task events and tool results remain the
   durable source of truth. Expand the current activity row for tool history.
4. Confirm requested calendar actions on the authorized phone, or approve a
   delivery bound to its exact file hash. Download, preview or share approved files.
5. Review task results and outstanding confirmations in the notification center.

## Data and execution boundaries

SQLite stores sessions, requests, schedules, execution observations, notifications
and receipts. Workspace files and delivery snapshots remain files. The memory SDK
uses its existing SQLite/Qdrant data domain under the same private service home.
Back up the complete home with the service stopped; do not copy live database files.

File tools stay within the session workspace. Commands and Skill scripts run in
non-root Docker containers with a read-only root, resource limits and no network.
Configured MCP servers run in their own trust boundary; they are not automatically
containerized. Docker socket access grants host authority to the service operator.
The command container is not a separate VM.

Service restart checks original tasks and calls. Human-stopped tasks stay stopped;
unknown side effects require original-operation inspection rather than blind replay.
Recovery depends on real tool observations and model validation; it is not a claim
that every interrupted task finishes unattended.

## Personal features

- [Todos, reminders and phone calendar](personal-planner.zh-CN.md)
- [Notification center](notification-center.zh-CN.md)
- [Remote task push](push.md)
- [Memory management](memory-management.md)
- [Self-hosted speech transcription](voice-input.zh-CN.md)
- [Build the mobile app](../apps/mobile/README.md)

The service is single-owner and runs one active Agent task at a time. It does not
include email integration, general remote phone control, multi-tenant accounts or
multi-agent orchestration. iOS and physical-device acceptance remain separate from
Android emulator checks. Deploying on a permanent public host and receiving actual
FCM/APNs notifications require the owner's infrastructure and native credentials.
