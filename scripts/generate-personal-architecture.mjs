import { readFile, writeFile } from 'node:fs/promises'

// Source-grounded product map. Shared core means shared code, not a shared process.
const out = new URL('../docs/assets/', import.meta.url)
const colors = { paper: '#f7f9f6', ink: '#202d26', muted: '#56695e', line: '#cbd8ce', accent: '#376d47', tint: '#e1eee0', white: '#ffffff', link: '#23796f' }
const locales = {
  'zh-CN': {
    title: '一个 Harness，两种宿主。', subtitle: '在终端执行，在手机交办；目标、上下文、工具与恢复共用同一个内核。',
    clients: '交互入口', hosts: '宿主与生命周期', core: '共享 Agent Harness', adapters: '能力适配', execution: '执行与隔离', data: '持久化数据',
    mobile: ['原生手机客户端', '流式对话 · 附件 · 执行历史 · 文件预览', '待办 / 日历确认 · 语音草稿 · 记忆管理'],
    terminal: ['终端与程序接口', 'pi-tui · JSON CLI · TypeScript API', '会话管理 · 交互停止 · 恢复'],
    service: ['个人服务宿主', 'HTTP / SSE · 个人凭据 · 单活动任务队列', '定时 / 提醒 · 启动恢复 · 哈希交付确认', '通知中心 / 推送账本 · 日历设备回执'],
    local: ['本机宿主', '本地配置 · 权限策略 · 进程生命周期', '受管环境 · 运行资源准备', '独立会话与数据目录'],
    transport: 'HTTPS 请求 / SSE 进度', inprocess: '本机调用', bind: '注册能力与宿主策略', same: '复用代码，各自运行；不是两个 Agent，也不是同一个共享进程',
    coreTitle: '目标 → 决策 → 执行 → 观察 → 验收',
    coreSub: '目标与用户约束贯穿整轮任务；工具返回的真实观察决定下一步。',
    steps: ['上下文组装', '模型决策', '候选 / 参数校验', '工具调度与观察', '交付验证'],
    coreFoot: '历史选择 / 压缩 / 来源引用    ·    动作 / 尝试 / 观察账本    ·    停止 / 继续 / 未知副作用核对',
    model: ['模型适配', 'Chat Completions / Responses', '流式输出 · 多模态 · 用量记录'],
    skills: ['文件与 Skill', '读取 / 搜索 / 修改 / 产物', '按需加载指令 · 通过宿主运行脚本'],
    mcp: ['MCP 扩展', 'stdio / Streamable HTTP', '主人配置的外部服务与权限'],
    memory: ['长期记忆', 'Mem0 / Qdrant · 来源与生命周期', '召回 / 更新 / 遗忘 · 原 SDK 回执'],
    worker: ['个人服务：Docker Worker', '命令 / Skill 脚本 · Node / Python / FFmpeg', '非 root · 只读根 · 无网络 · 会话工作区挂载'],
    native: ['终端：本机受管执行', 'Windows LPAC + Job · macOS 进程监督', '固定版本资源 · 依赖环境 · 原操作检查'],
    speech: ['语音：独立临时容器', '录音上传 → CPU Whisper → 编辑草稿', '离线推理 · 有界音频 · 临时文件清理'],
    runtimeNote: '宿主选择执行器；MCP 不自动进入 Docker。语音转写是服务能力，不经过 Agent 决策循环。',
    saved: ['任务与会话事实', 'SQLite：消息、调用意图、观察、队列、提醒、通知与设备回执'],
    files: ['工作区与记忆数据', '文件：素材、日志、交付快照；记忆 SDK：SQLite / Qdrant'],
    footer: '服务端持有模型 Key；命令容器与手机不持有模型 Key。个人服务与 CLI 的数据目录彼此独立。',
    push: '远程推送：Expo → FCM / APNs；需主人配置项目，平台回执与已读状态分别记录。',
  },
  en: {
    title: 'One harness. Two hosts.', subtitle: 'Execute in the terminal. Delegate from your phone. Share the task core, not the runtime process.',
    clients: 'INTERFACES', hosts: 'HOSTS & LIFECYCLE', core: 'SHARED AGENT HARNESS', adapters: 'CAPABILITY ADAPTERS', execution: 'EXECUTION & ISOLATION', data: 'DURABLE DATA',
    mobile: ['Native mobile client', 'Streaming chat · Attachments · Activity · File previews', 'Todos / Calendar approval · Voice drafts · Memory'],
    terminal: ['Terminal & developer API', 'pi-tui · JSON CLI · TypeScript API', 'Sessions · Stop · Resume / recover'],
    service: ['Personal-service host', 'HTTP / SSE · Owner credential · Serial task queue', 'Schedules / Reminders · Recovery · Hash-bound delivery', 'Inbox / Push ledger · Native calendar receipts'],
    local: ['Local host', 'Configuration · Access policy · Process lifecycle', 'Managed environments · Runtime resources', 'Separate sessions and data home'],
    transport: 'HTTPS requests / SSE progress', inprocess: 'Local calls', bind: 'Bind capabilities & host policy', same: 'Shared implementation, separate instances; no second Agent loop',
    coreTitle: 'Goal → Decision → Execution → Observation → Verification',
    coreSub: 'User constraints stay attached to the task. Actual tool observations drive the next step.',
    steps: ['Assemble context', 'Model decision', 'Validate candidate', 'Dispatch & observe', 'Verify delivery'],
    coreFoot: 'History / Compaction / Sources    ·    Action / Attempt / Observation ledger    ·    Stop / Resume / Inspect unknown effects',
    model: ['Model adapters', 'Chat Completions / Responses', 'Streaming · Multimodal · Usage receipts'],
    skills: ['Files & Skills', 'Read / Search / Edit / Artifacts', 'Load instructions · Host-executed scripts'],
    mcp: ['MCP extensions', 'stdio / Streamable HTTP', 'Owner-configured external services'],
    memory: ['Long-term memory', 'Mem0 / Qdrant · Sources & lifecycle', 'Recall / Update / Forget · SDK receipts'],
    worker: ['Service: Docker worker', 'Commands / Skill scripts · Node / Python / FFmpeg', 'Non-root · Read-only root · Offline · Workspace mount'],
    native: ['Terminal: managed native execution', 'Windows LPAC + Job · macOS supervision', 'Pinned resources · Environments · Original-call checks'],
    speech: ['Speech: temporary container', 'Recording → CPU Whisper → Editable draft', 'Offline inference · Bounded audio · Cleanup'],
    runtimeNote: 'Hosts select executors; MCP is not automatically sandboxed. Speech bypasses the Agent decision loop.',
    saved: ['Task & session facts', 'SQLite: messages, intent, observations, queue, reminders, notification / device receipts'],
    files: ['Workspaces & memory', 'Files: assets, logs, delivery snapshots; memory SDK: SQLite / Qdrant'],
    footer: 'Model keys stay on the host, outside mobile and command containers. CLI and service data homes are separate.',
    push: 'Remote push: Expo → FCM / APNs; owner project required. Provider receipts and human read state are separate.',
  },
  ja: {
    title: 'ひとつの Harness、ふたつのホスト。', subtitle: 'ターミナルで実行し、スマートフォンで依頼。同じタスクコアを異なるホストで利用。',
    clients: 'インターフェース', hosts: 'ホストとライフサイクル', core: '共有 AGENT HARNESS', adapters: '機能アダプター', execution: '実行と分離', data: '永続データ',
    mobile: ['ネイティブモバイル', 'ストリーム会話 · 添付 · 実行履歴 · プレビュー', 'ToDo / カレンダー確認 · 音声下書き · 記憶管理'],
    terminal: ['ターミナル / 開発者 API', 'pi-tui · JSON CLI · TypeScript API', 'セッション · 停止 · 再開 / 復旧'],
    service: ['パーソナルサービスホスト', 'HTTP / SSE · 個人認証 · 直列タスクキュー', '定期実行 / リマインダー · 復旧 · ハッシュ承認', '通知 / プッシュ台帳 · 端末カレンダー応答'],
    local: ['ローカルホスト', '設定 · 権限ポリシー · プロセス管理', '管理環境 · ランタイム準備', '独立したセッションとデータ'],
    transport: 'HTTPS リクエスト / SSE 進捗', inprocess: 'ローカル呼び出し', bind: '機能とホストポリシーを登録', same: '実装を共有し、別々に実行。第2の Agent ループは持たない',
    coreTitle: '目標 → 判断 → 実行 → 観測 → 検証', coreSub: 'ユーザーの制約を保持し、ツールの実際の観測から次の行動を決定。',
    steps: ['文脈を組み立て', 'モデル判断', '候補 / 引数を検証', '実行して観測', '成果物を検証'],
    coreFoot: '履歴 / 圧縮 / 出典    ·    行動 / 試行 / 観測の台帳    ·    停止 / 再開 / 不明な副作用の確認',
    model: ['モデルアダプター', 'Chat Completions / Responses', 'ストリーム · マルチモーダル · 使用量'],
    skills: ['ファイルと Skill', '読取 / 検索 / 編集 / 成果物', '指示の読込 · ホストで実行'],
    mcp: ['MCP 拡張', 'stdio / Streamable HTTP', '所有者が設定する外部サービス'],
    memory: ['長期記憶', 'Mem0 / Qdrant · 出典とライフサイクル', '想起 / 更新 / 忘却 · SDK 応答'],
    worker: ['サービス：Docker Worker', 'コマンド / Skill · Node / Python / FFmpeg', '非 root · 読取専用 root · オフライン · 作業領域'],
    native: ['ターミナル：ネイティブ実行', 'Windows LPAC + Job · macOS プロセス監督', '固定リソース · 管理環境 · 元の操作を確認'],
    speech: ['音声：一時コンテナー', '録音 → CPU Whisper → 編集可能な下書き', 'オフライン推論 · 入力上限 · 一時ファイル削除'],
    runtimeNote: '実行方式はホストが選択。MCP は自動で分離されず、音声転写は Agent 判断ループを通らない。',
    saved: ['タスクとセッションの事実', 'SQLite：会話、実行意図、観測、キュー、予定、通知と端末応答'],
    files: ['作業領域と記憶データ', 'ファイル：素材、ログ、成果物；記憶 SDK：SQLite / Qdrant'],
    footer: 'モデルキーはホストに保持し、端末やコマンドコンテナーには渡さない。CLI とサービスのデータは独立。',
    push: 'プッシュ：Expo → FCM / APNs。所有者の設定が必要。配信応答と既読状態は別々に記録。',
  },
}
const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const font = 'Segoe UI, Noto Sans, Microsoft YaHei, Yu Gothic, sans-serif'
const text = (x, y, value, size = 20, color = colors.ink, weight = 400, extra = '') => `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}" ${extra}>${esc(value)}</text>`
const rect = (x, y, w, h, fill = colors.white, stroke = colors.line, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${fill}" stroke="${stroke}" ${extra}/>`
const line = (x1, y1, x2, y2, dashed = false) => `<path d="M${x1} ${y1} V${y2}" fill="none" stroke="${colors.muted}" stroke-width="2" marker-end="url(#rw-arrow)" ${dashed ? 'stroke-dasharray="5 5"' : ''}/>`
function card(x, y, w, h, content, code, focal = false) {
  return `<g data-node="${esc(content[0])}">${rect(x, y, w, h, focal ? colors.tint : colors.white, focal ? colors.accent : colors.line)}
    ${text(x + 24, y + 36, content[0], 25, colors.ink, 600)}
    ${content.slice(1).map((t, i) => text(x + 24, y + 72 + i * 30, t, 18, colors.muted)).join('')}
    ${text(x + 24, y + h - 18, code, 14, colors.muted, 400, 'font-family="Consolas, monospace"')}</g>`
}
for (const [locale, t] of Object.entries(locales)) {
  const slug = `personal-architecture-${locale}`
  const section = (y, n, label) => text(48, y, `${n}  /  ${label}`, 15, colors.muted, 600, 'letter-spacing="1.4"')
  let body = rect(0, 0, 1600, 1600, colors.paper, colors.paper)
  body += text(48, 48, 'RUNWEFT   /   PERSONAL AGENT', 16, colors.accent, 600, 'letter-spacing="2.2"')
  body += text(48, 106, t.title, 43, colors.ink, 650) + text(48, 144, t.subtitle, 21, colors.muted)
  body += section(192, '01', t.clients)
  body += card(48, 212, 940, 148, t.mobile, 'apps/mobile · React Native / Expo / Paper')
  body += card(1032, 212, 520, 148, t.terminal, 'src/cli · src/index.ts')
  body += line(508, 360, 508, 420) + text(532, 396, t.transport, 16, colors.link)
  body += line(1292, 360, 1292, 420) + text(1316, 396, t.inprocess, 16, colors.muted)
  body += section(404, '02', t.hosts)
  body += card(48, 420, 940, 196, t.service, 'src/server · Node.js', true)
  body += card(1032, 420, 520, 196, t.local, 'src/host.ts')
  body += line(508, 616, 508, 688) + line(1292, 616, 1292, 688)
  body += text(532, 650, t.bind, 16, colors.muted)
  body += section(664, '03', t.core)
  body += rect(48, 688, 1504, 252, colors.tint, colors.accent)
  body += text(76, 730, t.coreTitle, 30, colors.ink, 600) + text(76, 766, t.coreSub, 20, colors.muted)
  t.steps.forEach((step, i) => {
    const x = 76 + i * 296
    body += rect(x, 792, 268, 54, colors.white, '#b6cdbb') + text(x + 18, 826, `${i + 1}  ${step}`, 21, colors.ink, 600)
    if (i < 4) body += `<path d="M${x + 272} 819 H${x + 288}" stroke="${colors.muted}" stroke-width="2" marker-end="url(#rw-arrow)"/>`
  })
  body += text(76, 882, t.coreFoot, 18, colors.muted)
  body += text(76, 916, 'src/core/agent.ts · context · ledger · adopt · dispatch · delivery · recovery', 15, colors.muted, 400, 'font-family="Consolas, monospace"')
  const xs = [48, 432, 816, 1200], widths = [360, 360, 360, 352]
  body += section(988, '04', t.adapters)
  for (let i = 0; i < 4; i++) body += line(xs[i] + widths[i] / 2, 940, xs[i] + widths[i] / 2, 1008)
  ;[t.model, t.skills, t.mcp, t.memory].forEach((a, i) => {
    body += card(xs[i], 1008, widths[i], 148, a, ['providers/', 'tools/ · skill-catalog', 'tools/mcp.ts', 'memory-sdk.ts'][i])
  })
  body += section(1204, '05', t.execution)
  body += card(48, 1224, 524, 152, t.worker, 'server/docker.ts')
  body += card(592, 1224, 500, 152, t.native, 'execution/ · Windows / macOS')
  body += card(1112, 1224, 440, 152, t.speech, 'server/speech.ts · deploy/transcribe.py')
  body += text(48, 1404, t.runtimeNote, 17, colors.muted)
  body += section(1448, '06', t.data)
  body += rect(48, 1468, 1504, 80, '#edf2ec')
  body += text(72, 1496, t.saved[0], 20, colors.ink, 600) + text(72, 1526, t.saved[1], 16, colors.muted)
  body += text(864, 1496, t.files[0], 20, colors.ink, 600) + text(864, 1526, t.files[1], 16, colors.muted)
  body += text(48, 1578, t.push, 16, colors.muted)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1600" role="img" aria-labelledby="${slug}-title ${slug}-desc" font-family="${font}"><title id="${slug}-title">Runweft — ${esc(t.title)}</title><desc id="${slug}-desc">${esc(t.subtitle)} ${esc(t.same)} ${esc(t.footer)}</desc><defs><marker id="rw-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M1 1 L9 5 L1 9" fill="none" stroke="${colors.muted}" stroke-width="1.5"/></marker></defs>${body}</svg>`
  const html = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Runweft architecture</title><style>*{box-sizing:border-box}body{margin:0;background:${colors.paper};color:${colors.ink};font-family:${font}}.figure{overflow-x:auto}svg{display:block;width:1600px;min-width:1600px;height:auto;margin:auto}footer{max-width:1600px;padding:20px 48px 32px;margin:auto;font-size:16px;color:${colors.muted}}</style></head><body><main class="figure">${svg}</main><footer>${esc(t.same)}<br>${esc(t.footer)}</footer></body></html>`
  await writeFile(new URL(`${slug}.html`, out), html)
  // Export the inline SVG from the editable HTML, keeping one geometry source.
  await writeFile(new URL(`${slug}.svg`, out), html.match(/<svg[\s\S]*?<\/svg>/)[0] + '\n')
}
