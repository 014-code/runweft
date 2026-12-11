# Architecture

[English README](../README.md) · [中文首页](../README.zh-CN.md) · [日本語](../README.ja.md)

Runweft is a local Node.js host around a task harness. TUI, JSON CLI and the public TypeScript API create the same host and use the same Agent, Registry and persistent ledger.

## Personal-agent overview

![Runweft personal-agent architecture](assets/personal-architecture-en.svg)

[English SVG](assets/personal-architecture-en.svg) · [中文 SVG](assets/personal-architecture-zh-CN.svg) · [日本語 SVG](assets/personal-architecture-ja.svg)

The overview separates native mobile/terminal interfaces, their hosts, the shared
Agent implementation, capability adapters, execution environments and persistent
state. Shared code does not mean that CLI and service use one process or database.
Speech is a direct service route; configured MCP services keep their own trust
boundary. The diagram records the push integration, not verified platform delivery.

Regenerate the editable HTML and SVG with
`node scripts/generate-personal-architecture.mjs`. PNGs are browser exports of
those SVGs. The figures use the mobile light palette and offline system fonts.

## Complete capability map

![Runweft complete architecture](assets/architecture-full-en.svg)

[Full-size English SVG](assets/architecture-full-en.svg) · [完整中文 SVG](assets/architecture-full-zh-CN.svg) · [日本語 SVG](assets/architecture-full-ja.svg)

The figure expands 22 components across four layers. The coordinator strip shows the actual task cycle. Containment groups responsibilities; the vertical arrows show shared entry and layer use, not a claim that each capability is a separately deployed service or a separate Agent. In particular, an MCP server runs within its own boundary, not automatically inside the local execution LPAC.

For a first read, the [compact overview](assets/architecture-en.svg) groups the same responsibilities into nine blocks. The complete figure keeps goals, context, adoption, dispatch, failures, delivery, recovery, memory observation, dependency supply and host permissions distinct.

## Module ownership

| Layer / component | Main code | Responsibility |
| --- | --- | --- |
| Terminal | [`src/cli/tui.ts`](../src/cli/tui.ts), [`main.ts`](../src/cli/main.ts) | Stream public events, accept messages/supplements, attach media, switch sessions and stop work. |
| JSON CLI | [`src/cli/main.ts`](../src/cli/main.ts), [`management.ts`](../src/cli/management.ts) | Run/resume/recover, emit JSON events and manage saved sessions. |
| Programmatic API | [`src/index.ts`](../src/index.ts), [`host.ts`](../src/host.ts) | Compose the same local host with explicit configuration and injected adapters. |
| Task coordinator | [`src/core/agent.ts`](../src/core/agent.ts) | Own the current task loop, clarification, continuation and lifecycle. |
| Goals and directives | [`goal-schema.ts`](../src/core/goal-schema.ts), [`directives.ts`](../src/core/directives.ts) | User-source-backed constraints, criteria, file requirements and revisions. |
| Context/history | [`context.ts`](../src/context.ts), [`history.ts`](../src/core/history.ts) | Sending-copy projection, rolling summaries, source chains and original readback. |
| Candidate adoption | [`contracts.ts`](../src/contracts.ts), [`ledger.ts`](../src/core/ledger.ts) | Validate the action and ensure its input, goal, state, catalog and permission bindings are current. |
| Action/Attempt/Observation | [`ledger.ts`](../src/core/ledger.ts), [`storage.ts`](../src/storage.ts) | Durable intent, attempts, actual observations and progress fingerprints. |
| Dispatch | [`tool-dispatch.ts`](../src/core/tool-dispatch.ts) | Preconditions, tool arguments, execution, result classification and artifact capture. |
| Failures and continuation | [`failures.ts`](../src/core/failures.ts), [`model-call.ts`](../src/core/model-call.ts) | Distinguish cancellation, capacity, provider and execution failures; preserve truncated output and real exchange usage. |
| Delivery verification | [`verification.ts`](../src/core/verification.ts), [`evidence.ts`](../src/core/evidence.ts), [`artifacts.ts`](../src/core/artifacts.ts) | Independent criterion/evidence review, reference validation and artifact versions. |
| Original-effect recovery | [`recovery.ts`](../src/core/recovery.ts) | Inspect the exact original operation and reconcile effects from positive evidence; retain unknown outcomes. |
| Model adapters | [`src/providers/`](../src/providers) | Chat/Responses streaming, media messages/routes, capacity limits and request-scoped identity. |
| Registry, files and media | [`registry.ts`](../src/tools/registry.ts), [`files.ts`](../src/tools/files.ts), [`media.ts`](../src/tools/media.ts) | Schemas, effect types, permissions, catalog refresh, file operations and media references. |
| Memory engine | [`memory-sdk.ts`](../src/memory-sdk.ts), [`vendor/memory/`](../vendor/memory) | Original Mem0/Qdrant engine, extraction, review, retrieval, replacement and logical forgetting. |
| Skills | [`skills.ts`](../src/tools/skills.ts) | Discover/read/refresh file-based instructions; execute scripts through ordinary tools. |
| MCP | [`mcp.ts`](../src/tools/mcp.ts), [`mcp-media.ts`](../src/tools/mcp-media.ts) | stdio/HTTP connections, schemas, tool-list updates, media results and connection lifecycle. |
| Memory observation lifecycle | [`memory.ts`](../src/memory.ts), [`tools/memory-sdk.ts`](../src/tools/memory-sdk.ts) | Provenance, post-delivery observation jobs, original-event inspection and explicit memory tools. |
| Managed execution / jobs | [`runner.ts`](../src/execution/runner.ts), [`jobs.ts`](../src/tools/jobs.ts), [`job-worker.ts`](../src/tools/job-worker.ts) | Private snapshots, process lifecycle, checked publication and original background job inspection. |
| Runtime / dependency supply | [`assets.ts`](../src/execution/assets.ts), [`environment.ts`](../src/execution/environment.ts), [`dependencies.ts`](../src/execution/dependencies.ts) | Pinned downloads, integrity inventories, native checks, immutable environments, locks and leases. |
| Persistent state / artifacts | [`storage.ts`](../src/storage.ts), [`sessions.ts`](../src/sessions.ts), [`artifacts.ts`](../src/core/artifacts.ts) | Session CRUD, SQLite integrity/writer checks, task records and versioned files. |
| Host policy / lifecycle | [`host.ts`](../src/host.ts), [`permissions.ts`](../src/permissions.ts) | Adapter composition, configured-secret redaction, access policy, cancellation and orderly close. |

## A task through the system

1. The host opens a session, acquires its writer lock and initializes the current task. A human supplement advances its input revision; it does not overwrite an old execution intent.
2. Context preparation projects the sending copy. Current constraints and unresolved effects stay protected; summaries retain provenance and original history remains readable.
3. The model adapter makes a physical request. Provider identity and actual nullable usage are recorded. Truncation continues the same candidate before any tool dispatch.
4. The Agent validates the action and current binding. Input, goal, permission or catalog changes reject stale candidates. A clarification returns to the user within the same task.
5. For tools, dispatch saves intent before calling the adapter. The returned stdout, error, observation and artifact versions are facts for the next decision. A running background Job is not a finished task.
6. Delivery goes through independent criterion and evidence review. Missing or stale files and incorrect references must be corrected; they cannot be replaced by a claim of completion.
7. With memory enabled, a delivered task may enqueue an observation. The original memory engine independently extracts, organizes and verifies durable facts. Same-event receipts prevent duplicate observation work.

`--continue` explicitly continues an interrupted task. `--recover` enters original-operation inspection when effects are unknown. A known local process exit does not alone prove every external business effect, and stopping is not rollback.

## State and trust boundaries

| Boundary | What crosses it | What remains authoritative |
| --- | --- | --- |
| User → host | Messages, attachments, settings and explicit supplements. | Actual user sources and their revisions. |
| Host → model provider | The prepared context and supported media. | Configured endpoint/model identity; provider-returned usage is separate from local estimates. |
| Host → memory SDK | A scoped local request over stdin and an ephemeral localhost model-adapter token. | Original SDK event and memory state; the SDK does not receive the real provider key. |
| Host → managed execution | Program, argv, private input snapshot and bounded environment. | Original process/Job receipts, logs and input/output hashes. Provider keys are not inherited. |
| Host → MCP server | A schema-validated tool call and configured service credentials, if any. | The server's real response and execution boundary; local cancellation does not establish remote rollback. |

Windows x64 uses an LPAC token, read-only runtime capabilities, private work ACLs and a kill-on-close Job. macOS arm64 uses current-user permissions with process supervision, not an OS sandbox. Linux has no supplied native runtime. See the README platform table for which behavior has native acceptance evidence.

## Storage and resources

The default data root is `~/.runweft`; `RUNWEFT_HOME` changes it. SQLite retains sessions/messages, physical calls, events, current revisions and append-only runtime records. Files retain full logs, output versions, runtime manifests, leases and dependency environments. The original memory engine keeps its own local state/history and Qdrant files under the same host data root.

Runtime supply verifies fixed archive hashes and native imports before use. Python dependencies require exact versions and wheel hashes; Node dependencies require package-lock v3 integrity. Environment IDs bind locks to the runtime version. Existing runtime files are verified before reuse; preparation failures retain concrete errors.

## Execution and Skill completion adapters

The current execution contract in `src/execution/contract.ts` carries step requirements, original call references and loaded Skill names. `readiness.ts` performs discovery in the actual managed environment; `resources.ts` checks original session, terminal receipt, directory identity and file hashes before preparing private read-only inputs. `recovery-options.ts` supplies decision hints from real observations through the generic `Registry.contextHints` port. These hints never grant permission or execute a replacement method.

`tools/skill-catalog.ts` owns file-based lifecycle and task-scoped loaded instructions; `skill-archives.ts` owns bounded directory/bundle/ZIP/TAR import and export. `skill_run`, `exec` and background jobs use the same `ManagedExecution`; there is no separate Skill agent or execution state machine. Exact arguments and behavior are documented in the [usage guide](usage.md).

## Editing the illustrations

The diagram text and geometry live in [`scripts/generate-docs-assets.mjs`](../scripts/generate-docs-assets.mjs). Running it generates self-contained HTML with inline SVG. The neighboring `.svg` exports are the README assets; keep them synchronized when editing the source. [Artwork notes](assets/README.md) describe design sources, typography, logo sources and the export format.

The compact diagram merges related capabilities; the complete diagram expands them. Both intentionally omit account systems, billing, desktop UI and business-specific services because those are not part of this standalone harness.


## Personal-service host

`src/server/host.ts` binds the same Agent to a personal-service workspace and
Docker executor. `service.ts` owns durable admission and serial task lifecycle;
`http.ts` exposes authenticated HTTP and SSE. `apps/mobile/` is a native client,
not a second Agent decision loop. The service and CLI keep separate data homes.

| Module | Responsibility |
| --- | --- |
| `src/server/docker.ts` | Isolated command execution and original-operation inspection. |
| `src/server/live.ts`, `presentation.ts` | Transient model/log streams and projections of committed events. |
| `src/server/deliveries.ts` | Hash-bound approval and immutable file snapshots. |
| `src/server/reminders.ts`, `todos.ts`, `calendar.ts` | Personal planning and confirmed native device receipts. |
| `src/server/push.ts` | Device registrations, committed-event push outbox, tickets and provider receipts. |
| `src/server/memory-view.ts` | Read existing SDK owner/project facts without model calls. |
| `src/server/speech.ts`, `deploy/transcribe.py` | Bounded native recordings transcribed in temporary offline CPU containers. |
| `src/server/backup.ts` | Cold backup and restore of the complete service data home. |

Memory changes remain sourced Agent operations, not direct edits from the phone.
Push tickets, provider handoff and human read state are separate facts. Command
containers do not hold model keys or a Docker socket; MCP servers retain their
own configured execution authority. See [server setup](personal-agent.md).
