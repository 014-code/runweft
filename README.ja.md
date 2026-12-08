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

**オープンソースのターミナル Agent Harness。自分のモデルキーで、タスク・文脈・実行をローカルに管理。**

ストリーミング対話、JSON CLI、TypeScript API を利用できます。依頼をツール呼び出しへ進め、実際の結果を確認し、失敗を修正して最終成果を独立に検証します。製品アカウントやアプリケーション用バックエンドは不要です。推論は設定したプロバイダーへ送信します。

- **継続する作業：** 目標、追加指示、文脈の圧縮、出典をつなぎます。
- **復旧できる実行：** 呼び出し意図、プロセス監視、成果物の版、元操作の調査。不明な書き込みは無条件に再実行しません。
- **拡張可能：** ファイル、コマンド、管理された Python/Node 環境、Skill、MCP、Mem0/Qdrant メモリ。

## 実行例

実際の CLI タスクです。CSV を読み、スクリプトのエラーから呼び出しを修正し、**3 件・合計 240** のレポートを生成・検証しました。

<img src="docs/assets/terminal-report-demo.png" alt="実際の Runweft CLI 出力。失敗した呼び出しを修正し、レポートを読み登録し、3 件・合計 240 を確認。" width="100%">

[タスクを再現](examples/report-demo) · [元のターミナルテキスト](examples/report-demo/terminal.txt)

<sub>実モデルによる Windows 実行の CLI 出力を xterm.js で再生して撮影しました。モデルの説明と結果は書き換えていません。</sub>

## クイックスタート

**Node.js 24.12+ と npm** が必要です。ソースからインストールします。

```sh
git clone https://github.com/014-code/runweft.git
cd runweft
npm ci
npm run build
```

自分のキーを設定して起動します。

```powershell
# PowerShell
$env:RUNWEFT_API_KEY = 'your-api-key'
# 別のプロバイダーやモデルの場合のみ:
$env:RUNWEFT_BASE_URL = 'https://your-provider.example/v1'
$env:RUNWEFT_MODEL = 'your-model'
node dist/cli/main.js
```

<details>
<summary>macOS シェル</summary>

```sh
export RUNWEFT_API_KEY='your-api-key'
export RUNWEFT_BASE_URL='https://your-provider.example/v1' # 任意
export RUNWEFT_MODEL='your-model'                        # 任意
node dist/cli/main.js
```

</details>

既定は OpenAI エンドポイントと `gpt-4.1-mini` です。既定の埋め込みモデルを利用できない場合は `--no-memory` を使用できます。初回のネイティブ実行でハッシュ固定のリソースを準備し、以降は検証済みファイルを再利用します。公開 npm パッケージはまだありません。

```sh
node dist/cli/main.js run "このフォルダーを調べて summary.md を作成" --cwd ./my-project
node dist/cli/main.js run --prompt-file task.txt --json
node dist/cli/main.js resume SESSION_ID --continue
node dist/cli/main.js resume SESSION_ID --recover
```

Enter で送信、Ctrl+C で作業を停止します。`--recover` は不明な元操作の影響を調査し、再送信しません。[設定、セッション、API、ツールの契約 →](docs/usage.md)

## アーキテクチャ

<img src="docs/assets/architecture-full-ja.svg" alt="Runweft の詳細構成。共通タスクコア、モデル・ツール・メモリのアダプター、管理実行環境、永続状態。" width="100%">

[原寸の図](docs/assets/architecture-full-ja.svg) · [概要図](docs/assets/architecture-ja.svg) · [ソース構成](docs/architecture.md)

## プラットフォーム

| 環境 | 実行方式 | 状況 |
| --- | --- | --- |
| Windows x64 | LPAC + kill-on-close Job、専用スナップショットと検証付きの反映。 | ネイティブテストと実タスクを検証済み。 |
| macOS arm64 | 現在のユーザー権限とプロセス監視。OS サンドボックスではありません。 | 実装済み。ネイティブ検証は未完了。 |
| Linux / その他 | 対応するネイティブランタイムを供給していません。 | ネイティブ実行は非対応。 |

Chat Completions / Responses に対応します。Skill と MCP は同じループを拡張し、外部 MCP サーバーには独自の実行境界があります。停止はロールバックではありません。[利用方法と制限](docs/usage.md)を参照してください。

## コントリビュート

不具合報告、小さな修正、文書、翻訳、環境検証を歓迎します。[貢献ガイド](CONTRIBUTING.ja.md)を読み、[Issue](https://github.com/014-code/runweft/issues) または PR を提出してください。英語・中国語・日本語を使用できます。

## ライセンスと謝辞

[Apache-2.0](LICENSE)。[pi-tui](https://github.com/earendil-works/pi)、[MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk)、[Mem0](https://github.com/mem0ai/mem0)、[Qdrant](https://github.com/qdrant/qdrant)、SQLite、Zod、YAML を使用しています。図の視覚構成は [AgentScope](https://github.com/agentscope-ai/agentscope) を参考にしています。

第三者のコード、ネイティブリソース、ロゴはそれぞれのライセンスと権利を保持します。[第三者通知](THIRD_PARTY_NOTICES.md)を参照してください。今回はソースの公開で、ネイティブアーカイブは Git に含めません。
