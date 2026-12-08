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

**开源终端 Agent Harness。使用自己的模型 Key，在本机持续管理任务、上下文与执行。**

通过流式终端、JSON CLI 或 TypeScript API 使用。Runweft 将请求推进为工具调用，查看真实结果、修正失败，再独立核对最终交付。无需产品账号或应用后端；推理请求发往用户配置的供应商。

- **持续推进：** 目标、用户补充、上下文压缩和来源引用保持关联。
- **可恢复执行：** 持久调用意图、进程监督、产物版本和原操作查询，不盲目重放未知写入。
- **可扩展工具：** 文件、命令、受管 Python/Node 环境、本地 Skill、MCP 和 Mem0/Qdrant 语义记忆。

## 看一次真实运行

真实 CLI 任务：读取 CSV，遇到脚本报错后修正调用，生成并验证报告：**3 项，总计 240**。

<img src="docs/assets/terminal-report-demo.png" alt="Runweft 真实 CLI 记录：修正失败的脚本调用，读取和注册报告，最终确认 3 项、总计 240。" width="100%">

[复现任务](examples/report-demo) · [原始终端文本](examples/report-demo/terminal.txt)

<sub>来自真实模型驱动的 Windows 任务；将实际 CLI 输出回放到 xterm.js 后截图，未改写模型说明或结果。</sub>

## 快速开始

需要 **Node.js 24.12+ 和 npm**，从源码安装：

```sh
git clone https://github.com/014-code/runweft.git
cd runweft
npm ci
npm run build
```

配置自己的 Key，然后启动终端：

```powershell
# PowerShell
$env:RUNWEFT_API_KEY = 'your-api-key'
# 使用其他供应商或模型时可选：
$env:RUNWEFT_BASE_URL = 'https://your-provider.example/v1'
$env:RUNWEFT_MODEL = 'your-model'
node dist/cli/main.js
```

<details>
<summary>macOS Shell</summary>

```sh
export RUNWEFT_API_KEY='your-api-key'
export RUNWEFT_BASE_URL='https://your-provider.example/v1' # 可选
export RUNWEFT_MODEL='your-model'                        # 可选
node dist/cli/main.js
```

</details>

默认使用 OpenAI 端点和 `gpt-4.1-mini`。供应商不支持默认向量模型时可使用 `--no-memory`。首次原生执行自动准备固定哈希资源，后续校验并复用本地文件。暂未发布公共 npm 包。

```sh
node dist/cli/main.js run "检查当前目录，生成 summary.md" --cwd ./my-project
node dist/cli/main.js run --prompt-file task.txt --json
node dist/cli/main.js resume SESSION_ID --continue
node dist/cli/main.js resume SESSION_ID --recover
```

Enter 提交，Ctrl+C 停止当前工作。`--recover` 核查原操作的未知影响，不重新提交原操作。[配置、会话、API 与工具契约 →](docs/usage.md)

## 项目架构

<img src="docs/assets/architecture-full-zh-CN.svg" alt="Runweft 完整架构：共享任务核心，模型、工具和记忆适配器，受管执行与持久状态。" width="100%">

[完整架构图](docs/assets/architecture-full-zh-CN.svg) · [简版总览](docs/assets/architecture-zh-CN.svg) · [源码架构说明](docs/architecture.md)

## 平台支持

| 平台 | 执行方式 | 状态 |
| --- | --- | --- |
| Windows x64 | LPAC + kill-on-close Job，私有快照与受检查的输出发布。 | 原生测试和真实任务已验证。 |
| macOS arm64 | 当前用户权限与进程监督，不是 OS 沙箱。 | 已实现，原生验收待完成。 |
| Linux / 其他架构 | 没有随项目供应的原生运行资源。 | 不支持原生执行。 |

模型支持 Chat Completions / Responses 协议。Skill 和 MCP 复用同一任务循环，外部 MCP 服务有自己的执行边界。停止不等于回滚，详见[使用与限制](docs/usage.md)。

## 参与贡献

欢迎问题反馈、聚焦修复、文档、翻译和平台验收。先阅读[贡献指南](CONTRIBUTING.zh-CN.md)，再提交 [Issue](https://github.com/014-code/runweft/issues) 或 PR；可使用中文、英文或日文。

## 许可证与致谢

[Apache-2.0](LICENSE)。使用 [pi-tui](https://github.com/earendil-works/pi)、[MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk)、[Mem0](https://github.com/mem0ai/mem0)、[Qdrant](https://github.com/qdrant/qdrant)、SQLite、Zod 和 YAML。架构图视觉组织参考 [AgentScope](https://github.com/agentscope-ai/agentscope)。

第三方代码、原生资源和 Logo 保留各自许可与权利，见[第三方声明](THIRD_PARTY_NOTICES.md)。本次发布源码，Git 中不包含原生二进制归档。
