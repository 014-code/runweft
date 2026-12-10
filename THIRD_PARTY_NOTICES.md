# Third-party notices and acknowledgements

This file distinguishes runtime dependencies, adapted components, and documentation artwork. Runweft source is licensed under Apache-2.0; third-party materials retain their own licenses. This source release does not include a public binary or npm distribution.

## Direct JavaScript dependencies

License labels below were checked against the installed packages used by version 0.4.0. Full notices remain in the corresponding upstream packages; this is not a complete transitive dependency inventory.

| Project | Use | Upstream license |
| --- | --- | --- |
| [pi-tui](https://github.com/earendil-works/pi/tree/main/packages/tui) | Terminal UI primitives and rendering. | MIT |
| [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) | stdio / Streamable HTTP and protocol schemas. | MIT |
| [YAML](https://github.com/eemeli/yaml) | Skill frontmatter parsing. | ISC |
| [Zod](https://github.com/colinhacks/zod) | Runtime schemas and validation. | MIT |
| [TypeScript](https://github.com/microsoft/TypeScript) | Development compiler and type checking. | Apache-2.0 |
| [xterm.js](https://github.com/xtermjs/xterm.js) | Headless terminal regression fixtures. | MIT |

Exact JavaScript versions are maintained in `package-lock.json`.

The optional mobile client has its own `apps/mobile/package-lock.json`. It uses
[Expo](https://github.com/expo/expo) (MIT), [React](https://github.com/facebook/react)
(MIT), [React Native](https://github.com/facebook/react-native) (MIT),
[React Native Paper](https://github.com/callstack/react-native-paper) (MIT),
React Native Web (MIT), React Native Safe Area Context (MIT), and AsyncStorage
(MIT). Expo Audio (MIT) provides native microphone recording; speech is transcribed
on the owner's server. Expo Vector Icons includes Material Community Icons; the glyph/font
licenses shipped with that package remain applicable (Material Design Icons:
Apache-2.0). The mobile icon adapts Runweft's original woven mark to the mobile
palette. Android build tools and SDK licenses are
accepted separately by developers and are not bundled in the source repository.

The personal worker uses [faster-whisper](https://github.com/SYSTRAN/faster-whisper)
(MIT), CTranslate2 (MIT) and the multilingual Whisper base weights converted by
SYSTRAN from [OpenAI Whisper](https://github.com/openai/whisper) (MIT). The model
is downloaded during image preparation and is not committed to this source tree.
Its weight SHA-256 is verified against the pinned upstream object. The OpenAI
[model license](deploy/whisper-LICENSE.txt) is retained in the image. Python speech
dependency versions and Linux x64 wheel hashes are in `deploy/speech-linux.lock.txt`;
installed packages retain their individual license files.

## Memory and native runtimes

[Mem0](https://github.com/mem0ai/mem0) and [Qdrant](https://github.com/qdrant/qdrant) provide the memory and vector-store foundations. Runweft carries an adapted, original local memory engine and host binding; its source and runtime provenance are recorded in [`vendor/memory/UPSTREAM.md`](vendor/memory/UPSTREAM.md), the platform locks, and [`vendor/memory/licenses/RUNTIME.md`](vendor/memory/licenses/RUNTIME.md).

[CPython](https://www.python.org/), [python-build-standalone](https://github.com/astral-sh/python-build-standalone), [FFmpeg](https://ffmpeg.org/), Node.js and npm supply runtime tools. The native resource archives retain their own license files and installed Python `dist-info` notices. FFmpeg licensing depends on the actual build; this file does not relabel every binary as having one universal license. The locks and source package notices remain authoritative.

[SQLite](https://www.sqlite.org/copyright.html) is used through Node's built-in SQLite API. The current module boundaries are documented in [`docs/architecture.md`](docs/architecture.md). No original product credential, account binding or private model key is a distributable component.

## Documentation artwork

- **AgentScope reference:** the organization of the architecture figures was inspired by the [AgentScope README](https://github.com/agentscope-ai/agentscope) and [its architecture image](https://img.alicdn.com/imgextra/i3/O1CN01k5XbA5dLCIB4S3xd_!!6000000003894-2-tps-2193-1564.png), inspected on 2026-12-08. Runweft's figure content, layout code and brand mark were drawn for this project. The original image is a reference, not a shipped Runweft architecture, dependency or claimed partnership.
- **Technology icons:** Node.js, TypeScript, Python, SQLite, npm, FFmpeg, Qdrant and Model Context Protocol silhouettes come from [Simple Icons](https://github.com/simple-icons/simple-icons). A copy of its [CC0 1.0 license](docs/assets/icons/CC0-1.0.txt) is retained. These normalized brand silhouettes may differ from full-color official wordmarks.
- **Mem0 mark:** the favicon is from [the upstream Mem0 artwork](https://github.com/mem0ai/mem0/blob/main/docs/logo/favicon.svg). A copy of the upstream repository's [license](docs/assets/icons/mem0-upstream-LICENSE.txt) accompanies it; trademark rights remain with the respective owner.
- **Runweft mark and generic glyphs:** the woven Runweft mark, terminal, JSON and model API symbols are original SVG drawings in the asset source. They are not approximations of an unrelated vendor logo.

Technology names and marks identify the corresponding components. Their owners retain applicable trademark rights; display does not imply endorsement. Individual source URLs, retrieval dates and SHA-256 values are in [`docs/assets/icons/sources.json`](docs/assets/icons/sources.json).
