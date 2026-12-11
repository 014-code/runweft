<p align="center"><img src="docs/assets/runweft-banner.svg" alt="Runweft" width="100%"></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a></p>

# Runweft

**把任务交给自己的 Agent，在终端工作，在手机上继续。**

Runweft 是开源、可自托管的个人 Agent。配置自己的模型 API Key，通过终端或手机客户端交办任务：处理文件、运行脚本、合成视频、管理待办与提醒。个人服务常驻运行，关闭手机客户端后任务继续，执行记录和文件保存在自己的机器上。

## 能做什么

- **真实执行与交付**：文件、命令和媒体处理，展示工具参数、运行日志与实际结果，确认后下载或分享文件。
- **持续任务**：保存目标、上下文、调用意图和观察，支持停止、继续及重启后的原任务核对；未知写入不会被盲目重放。
- **手机交办**：流式对话、附件、可折叠执行历史、通知中心、深浅色主题，录音转写后先进入可编辑草稿。
- **个人事项**：跨会话待办、北京时间提醒、简单定时任务，经你确认和本机授权后操作手机系统日历。
- **长期记忆**：跨会话召回，在手机查看记忆及来源，通过对话更正或遗忘。
- **扩展能力**：本地 Skill、MCP 和 OpenAI-compatible 模型接口，复用同一个 Agent 内核。

## 看它执行

### 在手机上继续

在原生 App 中交办任务、查看进度、管理自己的记忆。

<img src="docs/assets/mobile-preview.png" alt="Runweft Android：语音转写草稿、长期记忆与来源" width="100%">

### 在终端中执行

一次真实终端任务：读取 CSV，修正失败的脚本调用，检查并交付报告，得到 **3 条记录、合计 240**。

<img src="docs/assets/terminal-report-demo.png" alt="真实 CLI 输出：读取数据、修正脚本错误、验证并交付报告" width="100%">

[运行这个示例](examples/report-demo) · [原始终端输出](examples/report-demo/terminal.txt)

## 快速开始

需要 Node.js **24.12+**。

```sh
git clone https://github.com/014-code/runweft.git
cd runweft
npm ci
npm run build
```

### 在终端使用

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

Enter 提交，Ctrl+C 停止。供应商不支持默认向量模型时，可先用 `--no-memory`。[完整配置与 CLI 用法](docs/usage.md)

### 作为个人服务使用

在 Linux 主机上准备 Docker，配置模型后启动：

```sh
docker build -t runweft-worker:local -f deploy/worker.Dockerfile deploy
export RUNWEFT_API_KEY='your-api-key'
export RUNWEFT_BASE_URL='https://your-provider.example/v1'
export RUNWEFT_MODEL='your-model'
node dist/cli/main.js serve
```

服务默认监听 `127.0.0.1:8787`，首次启动在 `~/.runweft-server/access-token` 创建个人访问凭据。手机连接自己的 HTTPS 服务并输入该凭据；模型 Key 留在服务端。

[服务配置](docs/personal-agent.md) · [部署与备份](deploy/README.md) · [构建手机客户端](apps/mobile/README.md) · [后台推送配置](docs/push.md)

## 架构

终端和个人服务复用任务内核，分别管理本机执行和 Linux Docker 执行。手机通过个人服务接收进度、确认设备操作及获取交付。

```mermaid
flowchart LR
  CLI[Terminal / JSON CLI / TypeScript API] --> Local[Local host]
  App[Mobile app] --> Service[Personal service · HTTP / SSE]
  Service --> Queue[Queue · Schedules · Notifications]
  Local --> Core[Shared Agent core]
  Queue --> Core
  Core --> Context[Context · Validation · Ledger]
  Core --> Ext[Models · Skills · MCP · Memory]
  Local --> Native[Managed native execution]
  Queue --> Docker[Linux Docker execution]
  Service --> State[(Sessions · Workspaces · Deliveries)]
```



[完整架构说明](docs/architecture.md)

## 运行环境

| 入口 | 环境 |
| --- | --- |
| 终端执行 | Windows x64 已验证；macOS arm64 原生验收待完成，Linux 终端原生执行暂不支持。 |
| 个人服务 | Linux x64、Docker；与终端使用独立数据目录。 |
| 手机客户端 | Android 安装版；iOS 尚未验收。后台推送需自己的 EAS / FCM 或 APNs 配置。 |

语音在自有服务上离线转写，手机仍需连接服务。MCP 是主人配置的外部服务，不自动拥有 Docker 隔离。[语音说明](docs/voice-input.zh-CN.md) · [个人事项](docs/personal-planner.zh-CN.md)

## 参与贡献

欢迎代码、文档、翻译、问题复现和平台适配。阅读[贡献指南](CONTRIBUTING.zh-CN.md)，通过 [Issues](https://github.com/014-code/runweft/issues) 或 PR 参与；支持中文、英文和日文交流。

## 许可证

[Apache-2.0](LICENSE)。第三方依赖和图形许可见[第三方声明](THIRD_PARTY_NOTICES.md)。
