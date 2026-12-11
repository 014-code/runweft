<p align="center"><img src="docs/assets/runweft-banner.svg" alt="Runweft" width="100%"></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a></p>

# Runweft

**自分の Agent に仕事を任せ、ターミナルからスマートフォンへ。**

Runweft はオープンソースのセルフホスト型パーソナル Agent です。自分のモデル API キーを設定し、ファイル処理、スクリプト実行、動画合成、ToDo やリマインダーを依頼できます。アプリを閉じてもサーバーは処理を続け、記録とファイルは自分のマシンに保存されます。

## 主な機能

- **実行と成果物**：ファイル、コマンド、メディア処理。引数・ログ・結果を確認し、承認したファイルを取得。
- **継続するタスク**：目標、コンテキスト、実行意図と観測を保存。停止・継続・再起動後の確認に対応し、結果不明の書き込みを無条件に再実行しません。
- **モバイル**：ストリーミング会話、添付、折りたたみ式実行履歴、通知一覧、テーマ、編集可能な下書きへの音声文字起こし。
- **個人の予定**：会話をまたぐ ToDo、北京時間のリマインダー、定期実行、明示的な確認を経た端末カレンダー操作。
- **長期記憶**：会話をまたぐ想起、記憶と出典の表示、会話による訂正・忘却リクエスト。
- **拡張**：同じ Agent コアでローカル Skill、MCP、OpenAI 互換 API を利用。

## 実行例

### スマートフォンで続ける

ネイティブアプリからタスクを依頼し、進捗と長期記憶を確認できます。

<img src="docs/assets/mobile-preview.png" alt="Runweft Android：音声の下書きと出典付き記憶" width="100%">

### ターミナルで実行

入力欄を固定したコンパクトな全画面会話。各ターンのツール呼び出しをまとめ、`Ctrl+O` で実行履歴を展開します。

ネイティブ TUI の実際の実行：CSV を読み、失敗したスクリプト呼び出しを修正し、**3 件、合計 240** のレポートを検証して出力。

<img src="docs/assets/terminal-report-demo.png" alt="Windows Terminal のネイティブ TUI：実際のツール履歴、エラーとレポート読取" width="100%">

[サンプルを実行](examples/report-demo) · [タスク記録](examples/report-demo/terminal.txt)

## クイックスタート

Node.js **24.12+** が必要です。

```sh
git clone https://github.com/014-code/runweft.git
cd runweft
npm ci
npm run build
```

### ターミナル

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

`node dist/cli/main.js` で対話 TUI を開きます。`run --prompt-file … --json` は非対話の自動化用です。

| 操作 | キー |
| --- | --- |
| 送信 / 改行 | Enter / Shift+Enter |
| ツール履歴の展開 / 折りたたみ | Ctrl+O |
| 会話スクロール | PageUp / PageDown またはホイール |
| タスク停止 | Ctrl+C |
| ヘルプ / 終了 | `/help` / `/exit` |

実行中も追加指示を送信できます。既定の埋め込みモデルに対応しない場合は `--no-memory` を使用できます。[設定と CLI リファレンス](docs/usage.md)

### パーソナルサーバー

Docker を用意した Linux ホストで実行します。

```sh
docker build -t runweft-worker:local -f deploy/worker.Dockerfile deploy
export RUNWEFT_API_KEY='your-api-key'
export RUNWEFT_BASE_URL='https://your-provider.example/v1'
export RUNWEFT_MODEL='your-model'
node dist/cli/main.js serve
```

既定の接続先は `127.0.0.1:8787`。初回起動時に `~/.runweft-server/access-token` に個人用認証情報を作成します。アプリには自分の HTTPS アドレスとその認証情報を入力します。モデルキーはサーバーに保持されます。

[サーバー設定](docs/personal-agent.md) · [デプロイとバックアップ](deploy/README.md) · [モバイルのビルド](apps/mobile/README.md) · [プッシュ通知設定](docs/push.md)

## アーキテクチャ

同じタスクコアを使用し、ローカル実行と Linux Docker 実行を各ホストが管理します。

<img src="docs/assets/personal-architecture-ja.svg" alt="Runweft パーソナル Agent：端末、ホスト、共有コア、実行と永続データ" width="100%">

[SVG](docs/assets/personal-architecture-ja.svg) · [PNG](docs/assets/personal-architecture-ja.png)



[アーキテクチャ詳細](docs/architecture.md)

## 動作環境

| 入口 | 環境 |
| --- | --- |
| ターミナル実行 | Windows x64 検証済み。macOS arm64 実機検証待ち。Linux のネイティブ実行は未対応。 |
| サーバー | Linux x64 と Docker。ターミナルとは別のデータディレクトリ。 |
| モバイル | Android インストール版。iOS 未検証。プッシュには自分の EAS / FCM または APNs 設定が必要。 |

音声推論は自分のサーバーでオフライン実行しますが、端末からの接続は必要です。MCP サービスは独自の実行境界を持ちます。[音声入力](docs/voice-input.zh-CN.md) · [個人予定](docs/personal-planner.zh-CN.md)

## コントリビューション

コード、ドキュメント、翻訳、再現可能な報告、プラットフォーム対応を歓迎します。[ガイド](CONTRIBUTING.ja.md)を読み、[Issue](https://github.com/014-code/runweft/issues) または PR を作成してください。日本語・英語・中国語で参加できます。

## ライセンス

[Apache-2.0](LICENSE)。依存関係と画像の権利は[第三者ライセンス](THIRD_PARTY_NOTICES.md)を参照してください。
