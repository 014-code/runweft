<p align="center">
  <img src="docs/assets/runweft-banner.svg" alt="Runweft — Bring your key. Keep the thread." width="100%">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-245bd6" alt="Apache-2.0"></a>
  <img src="https://img.shields.io/badge/Node.js-24.12%2B-43853d?logo=nodedotjs&amp;logoColor=white" alt="Node.js 24.12+">
  <img src="https://img.shields.io/badge/version-0.4.0-64748b" alt="Version 0.4.0">
</p>

# Runweft

**An open-source terminal agent harness. Bring your own model key; keep the task, context and execution on your machine.**

Use a streaming terminal, JSON CLI or TypeScript API. Runweft turns a request into tool calls, observes real results, corrects failures and independently checks the final delivery. No product account or application backend is required; inference goes to your configured provider.

- **Continuous work:** goals, user supplements, context compaction and source references stay connected.
- **Recoverable execution:** durable tool intent, process supervision, versioned artifacts and original-operation inspection. Unknown writes are not blindly replayed.
- **Extensible tools:** files, commands, managed Python/Node environments, local Skills, MCP and Mem0/Qdrant semantic memory.

## See it run

A real CLI task: read a CSV, observe a script failure, correct the invocation and verify a report with **3 items, total 240**.

<img src="docs/assets/terminal-report-demo.png" alt="Actual Runweft CLI task: a failed script invocation is corrected, the report is read and registered, and the final response confirms 3 items and total 240." width="100%">

[Reproduce the task](examples/report-demo) · [Original terminal text](examples/report-demo/terminal.txt)

<sub>Captured from a real model-driven Windows run. The actual CLI output was replayed in xterm.js for the screenshot; commentary and results were not rewritten.</sub>

## Quickstart

Requires **Node.js 24.12+ with npm**. Install from source:

```sh
git clone https://github.com/014-code/runweft.git
cd runweft
npm ci
npm run build
```

Set your key and start the terminal:

```powershell
# PowerShell
$env:RUNWEFT_API_KEY = 'your-api-key'
# Optional for another provider/model:
$env:RUNWEFT_BASE_URL = 'https://your-provider.example/v1'
$env:RUNWEFT_MODEL = 'your-model'
node dist/cli/main.js
```

<details>
<summary>macOS shell</summary>

```sh
export RUNWEFT_API_KEY='your-api-key'
export RUNWEFT_BASE_URL='https://your-provider.example/v1' # optional
export RUNWEFT_MODEL='your-model'                        # optional
node dist/cli/main.js
```

</details>

Defaults: OpenAI endpoint + `gpt-4.1-mini`. Use `--no-memory` if your provider does not offer the default embedding model. The first native execution prepares hash-pinned runtime resources; later runs reuse verified local files. There is no public npm package yet.

```sh
node dist/cli/main.js run "Inspect this folder and write summary.md" --cwd ./my-project
node dist/cli/main.js run --prompt-file task.txt --json
node dist/cli/main.js resume SESSION_ID --continue
node dist/cli/main.js resume SESSION_ID --recover
```

Enter submits; Ctrl+C stops active work. `--recover` inspects original unknown effects without resubmission. [Configuration, sessions, API and tool contracts →](docs/usage.md)

## Architecture

<img src="docs/assets/architecture-full-en.svg" alt="Runweft architecture: shared task core, model/tool/memory adapters, managed execution and persistent state." width="100%">

[Full-size diagram](docs/assets/architecture-full-en.svg) · [Compact overview](docs/assets/architecture-en.svg) · [Architecture guide](docs/architecture.md)

## Platform support

| Platform | Execution | Status |
| --- | --- | --- |
| Windows x64 | LPAC + kill-on-close Job; private snapshots and checked output publication. | Native tests and real tasks verified. |
| macOS arm64 | Current-user permissions and process supervision; not an OS sandbox. | Implemented; native acceptance pending. |
| Linux / other architectures | No supplied native runtime. | Native execution unsupported. |

Model requests use Chat Completions or Responses. Skills and MCP extend the same loop; external MCP servers retain their own execution boundaries. Stop is not rollback. See [usage and limitations](docs/usage.md).

## Contribute

Bug reports, focused fixes, docs, translations and platform verification are welcome. Read [CONTRIBUTING](CONTRIBUTING.md), then [open an issue](https://github.com/014-code/runweft/issues) or a pull request. English, Chinese and Japanese are welcome.

## License and acknowledgements

[Apache-2.0](LICENSE). Built with [pi-tui](https://github.com/earendil-works/pi), [MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk), [Mem0](https://github.com/mem0ai/mem0), [Qdrant](https://github.com/qdrant/qdrant), SQLite, Zod and YAML. Architecture artwork is visually inspired by [AgentScope](https://github.com/agentscope-ai/agentscope).

Third-party code, native resources and marks retain their own licenses and rights. See [third-party notices](THIRD_PARTY_NOTICES.md). This is a source release; native archives are not checked into Git.
