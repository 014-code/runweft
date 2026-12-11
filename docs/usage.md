# Usage and configuration

[English](../README.md) · [简体中文](../README.zh-CN.md) · [日本語](../README.ja.md)

## Configuration

Use environment variables for `RUNWEFT_API_KEY`, optional `RUNWEFT_BASE_URL` and `RUNWEFT_MODEL`. `OPENAI_API_KEY` and `OPENAI_BASE_URL` are also recognized. Environment values override `~/.runweft/config.json`; `RUNWEFT_HOME` changes the data directory.

```json
{
  "model": "your-model",
  "baseUrl": "https://your-provider.example/v1",
  "protocol": "chat",
  "skillDirectories": ["./my-skills"],
  "mcpServers": {
    "local": { "command": "node", "args": ["/absolute/path/server.mjs"] },
    "remote": { "url": "https://your-mcp-server.example/mcp" }
  }
}
```

The [configuration schema](../src/config.ts) is authoritative. `protocol` is `chat` or `responses`. Defaults are OpenAI `https://api.openai.com/v1` and `gpt-4.1-mini`. Compatible endpoints need validation against their actual API; a shared protocol name does not imply every model supports media.

`mediaRoutes` declares model, protocol, optional endpoint/key, input types and capacity. Known model ceilings are enforced. Text/media estimates are separate from actual nullable provider usage. `--attach FILE` sends media supported by the selected route.

### Memory

Memory is enabled by default. OpenAI-compatible endpoints default to `text-embedding-3-small` / 1536 dimensions; Ark defaults to `doubao-embedding-vision-251215` / 1024. A chat-only provider may require a separate embedding endpoint/key:

```json
{
  "embedding": {
    "protocol": "openai",
    "model": "your-embedding-model",
    "dimensions": 1536,
    "baseUrl": "https://embedding-provider.example/v1"
  }
}
```

Use `--no-memory` for an invocation or `"memory": false` in configuration. Recalled memory is background, not authority over the current user request. Explicit remember/forget uses user provenance; post-delivery observation uses the original Mem0/Qdrant engine. Same-event receipts prevent duplicate observation. Logical forgetting removes facts from effective context, not from every historical record or backup.

### Terminal and sessions

Enter submits, Shift+Enter inserts a newline where supported, Ctrl+C stops active work. Input-method behavior depends on the terminal. TUI commands: `/attach PATH`, `/sessions`, `/session ID`, `/new`, `/rename NAME`, `/exit`.

Interactive mode uses a full-screen conversation with a fixed model/workspace
header and input area. Tool calls are grouped under each turn: the latest call
is visible by default; Ctrl+O expands their history and available result details.
PageUp/PageDown or the mouse wheel scroll the conversation. `/help` shows commands.
While a task runs, Enter sends additional guidance; Ctrl+C requests a stop.
`run` with a prompt remains a plain-output command for scripts and automation.
The footer reports cumulative provider-returned token counts for this UI session,
not a context-window percentage. The terminal is restored when the UI exits.

```sh
node dist/cli/main.js run --prompt-file task.txt --json
node dist/cli/main.js sessions
node dist/cli/main.js sessions rename SESSION_ID "New name"
node dist/cli/main.js sessions export SESSION_ID session.json
node dist/cli/main.js sessions import session.json
node dist/cli/main.js resume SESSION_ID
node dist/cli/main.js resume SESSION_ID --continue
node dist/cli/main.js resume SESSION_ID --recover
```

`--continue` explicitly resumes interrupted work. `--recover` inspects original effects without replaying an unknown write. `--new-task` starts unrelated work while retaining unresolved responsibility. Stopping a process is not rollback.

## Execution and recovery

Windows x64 uses LPAC and a kill-on-close Job. macOS arm64 uses current-user permissions, process supervision and read-only input files; it is not an OS sandbox. Linux/other architectures have no supplied native runtime.

Execution prepares a private snapshot and publishes changes only after permissions and original-version checks. Provider keys are not inherited by children. Python/FFmpeg resources are pinned by archive size/hash; Node/npm are copied and checked from the host installation. Resource preparation requires network access once unless a verified cache or a locally bundled artifact is available. Git does not contain native archives; no binary release is published with this source release.

These are Agent tool arguments, not shell commands:

| Tool / field | Contract |
| --- | --- |
| `execution_inspect` | Discover declared commands and Python modules in the actual managed environment. Does not run the requested body or import requested packages. |
| `requirements` | On `exec`, `exec_start`, `skill_run`: declare `pythonModules`, `commands`, `network` (`http`/`websocket`/`socket`), `childProcesses:true`. Missing is blocked; an unsuccessful probe stays unchecked. Network configuration does not prove service health. |
| `environment_prepare` | Build a versioned environment from exact Python wheel hashes or npm package-lock v3 integrity. Pass returned ID as `dependencyEnvironment`. No global pip/npm mutation. |
| `exec_start` / `exec_poll` / `exec_stop` | Start once and inspect/stop the original job. Running is not completed. |
| `priorCalls` / `requiredPriorCalls` | Inspect same-session original call receipts, directory identities and sealed file hashes. Supply private read-only copies through `RUNWEFT_PRIOR_RESOURCES`. Required resources unavailable means body not started; old records without identity proofs stay unavailable. |
| `operation_inspect` | Query the exact original operation without dispatching it again. Original-resource availability alone does not settle unknown external side effects. |

Recovery suggestions derive from real observations and the current tool catalog. They are decision aids, not permission or proof of readiness. An unrelated successful command does not retire an earlier failed method.

## Skills and MCP

Skills are found in `RUNWEFT_HOME/skills`, the working directory's `.runweft/skills`, and configured directories. `SKILL.md` needs YAML `name` and `description` matching its directory.

- `skills_list`, `skill_read`, `skills_refresh`: discover, load and refresh instructions. Read `SKILL.md` in the current task before executing; changing instructions or enabled state invalidates prior loading.
- `skill_save`: create/edit a managed Skill. Existing content needs `overwrite:true`; prior versions are retained locally. External source directories are not edited.
- `skill_import`: import a directory, ZIP, TAR/TAR.GZ or Runweft JSON bundle; reject traversal, links, duplicates and oversized input.
- `skill_export`: export to a new directory or a portable binary-capable JSON bundle; never overwrite an existing destination.
- `skill_enabled`, `skill_remove`: enable/disable; remove a managed entry while retaining a hidden local archive. External sources are not removed.
- `skill_run`: execute a loaded Python/Node script, including adjacent helpers, through the same managed executor as ordinary commands. Or pass `skills:[name]` to `exec`/`exec_start`; `@skill/name/path` selects a staged script and `RUNWEFT_SKILL_RESOURCES` maps private resource directories.

MCP supports stdio and Streamable HTTP, input validation, media results and tool-catalog changes. Configured external services retain their own execution and permission boundaries. OAuth login and MCP task extensions are not implemented.

## TypeScript API

From the repository root, save as `example.mjs` after building:

```js
import { createHost } from './dist/index.js'

const host = await createHost({ emit: event => console.log(event) })
try {
  const session = host.store.createSession(host.cwd)
  await host.agent.run(session, 'Inspect this folder and write a report.',
    new AbortController().signal)
  await host.flushMemory()
} finally {
  await host.close()
}
```

TUI, JSON CLI and API share the same Agent. Public exports are in [`src/index.ts`](../src/index.ts); [architecture](architecture.md) covers module ownership, state and trust boundaries.

## Data and distribution

SQLite/files under the data root contain sessions, calls, observations, artifact versions, logs, memory, runtime inventories and leases. Treat them as private task content. Do not put keys, environment files, personal session databases or runtime caches into issues or commits.

Runweft source is Apache-2.0. Third-party licenses and marks remain with their owners; see [notices](../THIRD_PARTY_NOTICES.md). Native artifacts retain their own build-specific licenses. Publishing this repository does not publish an npm package or grant a new license to third-party binaries.
