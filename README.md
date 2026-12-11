<p align="center"><img src="docs/assets/runweft-banner.svg" alt="Runweft" width="100%"></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a></p>

# Runweft

**Give your own agent a task. Work in the terminal, continue on your phone.**

Runweft is an open-source, self-hosted personal agent. Bring your model API key to process files, run scripts, compose videos, and manage todos and reminders. The personal server keeps working after you close the mobile app, with execution records and files on your own machine.

## Features

- **Execution and delivery:** file tools, commands and media processing, with actual arguments, logs, results and approved downloads.
- **Persistent tasks:** goals, context, tool intent and observations survive interruptions. Stop, continue and inspect original operations without blindly replaying unknown writes.
- **Mobile access:** streaming conversations, attachments, collapsible execution history, an inbox, light/dark themes and recorded speech transcribed into editable drafts.
- **Personal planning:** cross-conversation todos, Beijing-time reminders, simple schedules and explicitly confirmed phone-calendar operations.
- **Long-term memory:** recall across conversations, browse saved memories and sources, and prepare corrections or forgetting requests in chat.
- **Extensibility:** local Skills, MCP and OpenAI-compatible endpoints, using the same Agent core.

## See it run

### On your phone

Send tasks, review progress and manage your memory from the native app.

<img src="docs/assets/mobile-preview.png" alt="Runweft Android app: editable speech draft and saved memory with sources" width="100%">

### In the terminal

A compact full-screen conversation with a fixed composer. Each turn keeps its tool calls in one summary; press `Ctrl+O` to inspect the execution history.

A real task in the native terminal TUI: read a CSV, correct a failed script invocation, verify the report and deliver **3 items, total 240**.

<img src="docs/assets/terminal-report-demo.png" alt="Direct Windows Terminal TUI capture: expanded tool history, a real command error and report readback" width="100%">

[Run the example](examples/report-demo) · [Task transcript](examples/report-demo/terminal.txt)

## Quickstart

Requires Node.js **24.12+**.

```sh
git clone https://github.com/014-code/runweft.git
cd runweft
npm ci
npm run build
```

### Terminal

```powershell
$env:RUNWEFT_API_KEY = 'your-api-key'
$env:RUNWEFT_BASE_URL = 'https://your-provider.example/v1'
$env:RUNWEFT_MODEL = 'your-model'
node dist/cli/main.js
```

```sh
node dist/cli/main.js run --prompt-file task.txt --json
node dist/cli/main.js resume SESSION_ID --continue
```

Run `node dist/cli/main.js` for the interactive TUI; use `run --prompt-file … --json` for non-interactive automation.

| Action | Shortcut |
| --- | --- |
| Send / New line | Enter / Shift+Enter |
| Expand or collapse tool history | Ctrl+O |
| Scroll conversation | PageUp / PageDown or mouse wheel |
| Stop the current task | Ctrl+C |
| Help / Exit | `/help` / `/exit` |

Send additional guidance while a task runs. Use `--no-memory` if your provider does not offer the default embedding model. [Configuration and CLI reference](docs/usage.md)

### Personal server

On a Linux host with Docker, configure your model and start the service:

```sh
docker build -t runweft-worker:local -f deploy/worker.Dockerfile deploy
export RUNWEFT_API_KEY='your-api-key'
export RUNWEFT_BASE_URL='https://your-provider.example/v1'
export RUNWEFT_MODEL='your-model'
node dist/cli/main.js serve
```

The server listens on `127.0.0.1:8787`. First startup creates a personal credential at `~/.runweft-server/access-token`. Connect the mobile app to your HTTPS origin with this credential. Model keys stay on the server.

[Server setup](docs/personal-agent.md) · [Deployment and backups](deploy/README.md) · [Build the mobile app](apps/mobile/README.md) · [Remote push setup](docs/push.md)

## Architecture

Terminal and server share the task core, with separate hosts for native and Linux Docker execution. Mobile clients receive progress, confirm device operations and retrieve deliveries through the personal service.

<img src="docs/assets/personal-architecture-en.svg" alt="Runweft personal agent architecture: mobile, hosts, shared Harness, adapters, execution and durable data" width="100%">

[SVG](docs/assets/personal-architecture-en.svg) · [PNG](docs/assets/personal-architecture-en.png)



[Architecture reference](docs/architecture.md)

## Environments

| Entry | Environment |
| --- | --- |
| Terminal execution | Windows x64 verified. macOS arm64 native acceptance pending; Linux native terminal execution unsupported. |
| Personal server | Linux x64 with Docker; separate data home from the terminal. |
| Mobile app | Android native app; iOS acceptance pending. Remote push requires your own EAS / FCM or APNs configuration. |

Speech inference is offline on your own server; the phone still needs a server connection. Configured MCP services have their own execution boundaries. [Voice input](docs/voice-input.zh-CN.md) · [Personal planning](docs/personal-planner.zh-CN.md)

## Contributing

Code, docs, translations, reproducible issues and platform support are welcome. Read [the contribution guide](CONTRIBUTING.md), then open an [issue](https://github.com/014-code/runweft/issues) or PR. English, Chinese and Japanese discussions are welcome.

## License

[Apache-2.0](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for dependencies and artwork.
