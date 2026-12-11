# README artwork

## Assets

The current README overview is `personal-architecture-{en,zh-CN,ja}.svg`, with
editable HTML and browser-rendered PNG beside it. Regenerate its HTML/SVG with
`node scripts/generate-personal-architecture.mjs`. It uses the mobile light-theme
palette and offline system fonts. Its six layers distinguish interfaces, hosts,
the shared Harness, adapters, execution and persistence. The older
`architecture-full-*` figures remain detailed references for the terminal core.

| File family | Purpose |
| --- | --- |
| `runweft-banner.html` / `.svg` | Original Runweft wordmark, woven mark and README banner. |
| `architecture-full-{en,zh-CN,ja}.html` / `.svg` | Complete capability map: 22 components, four layers, task cycle and source-module labels. Detailed terminal-core reference. |
| `architecture-{en,zh-CN,ja}.html` / `.svg` | Compact nine-block overview, linked as a secondary view. |
| `terminal-report-demo.png` | Direct native Windows Terminal capture of an interactive model-driven task; inputs and committed-event transcript live in `examples/report-demo/`. |
| `icons/` | Local technology marks, notices and a hash/source inventory. |

The HTML files are self-contained editable figures; SVG exports contain the figure only, with accessible titles/descriptions and namespaced IDs. Logos are embedded as vector paths, not fetched during rendering. No remote fonts or scripts are needed.

## Design source

The user requested the presentation style of [AgentScope's README](https://github.com/agentscope-ai/agentscope). Its [current architecture image](https://img.alicdn.com/imgextra/i3/O1CN01k5XbA5dLCIB4S3xd_!!6000000003894-2-tps-2193-1564.png) was retrieved and visually inspected on 2026-12-08. Runweft borrows the idea of a central engine, grouped capabilities, light blue surfaces and recognizable technology marks. It does not copy AgentScope's supported services or multi-agent architecture into its own claims.

Project-local palette: paper `#f7f9fc`, ink `#18263a`, muted `#52647b`, focal blue `#245bd6`, borders `#cbd8e8`, core surface `#edf4fe`. These are chosen Runweft tokens, not claimed exact samples of an AgentScope brand specification. Typography uses the system stack Segoe UI / Noto Sans with Microsoft YaHei and Yu Gothic fallbacks; technical paths use Consolas / Menlo. There is no bundled commercial font or font download.

## Editing

Edit `scripts/generate-docs-assets.mjs` and run:

```sh
node scripts/generate-docs-assets.mjs
```

This regenerates the standalone HTML. Export the first inline SVG from each HTML to the corresponding `.svg`, preserving embedded vector symbols and accessible names; the committed exports are already available without any diagram tool. The initial exports were made with the `diagram-design` SVG export helper in system-font mode. When updating, check English, Chinese and Japanese for overflow before replacing all corresponding exports together.

At README width the figure is scaled to fit; each README also links the full-size SVG. The HTML keeps its authored canvas width and offers horizontal scrolling on narrower screens. Native browser SVG can be zoomed without losing text or icon detail.

The compact view merges core lifecycle responsibilities and runtime supply. The complete view expands goals/directives, history, candidate adoption, the action ledger, dispatch, failures, delivery, recovery, model/tool/Skill/MCP adapters, semantic memory, observation jobs, execution, resource supply, persistent state and host permissions. Neither view adds unimplemented account services, remote deployment or multi-agent orchestration.

For third-party rights and upstream sources, see [the project notices](../../THIRD_PARTY_NOTICES.md) and [the icon inventory](icons/sources.json).
