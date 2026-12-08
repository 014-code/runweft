# Contributing to Runweft

[English](CONTRIBUTING.md) · [简体中文](CONTRIBUTING.zh-CN.md) · [日本語](CONTRIBUTING.ja.md)

Thank you for helping make a task harness easier to use, inspect and extend. Useful contributions include reproducible bugs, small fixes, docs, translations, model compatibility reports and native platform verification. Reports may be written in English, Chinese or Japanese.

Runweft is an Apache-2.0 source project in development preview. By contributing, you agree to license your contribution under the [project license](LICENSE). Third-party code retains its original notices.

## Before starting

Search existing issues and pull requests. For a larger capability, explain the user workflow and proposed boundary in an issue before building it. A focused bug fix or documentation correction can go straight to a PR. Link related issues so the same work is not duplicated.

Read the [architecture](docs/architecture.md). Keep task progression in `src/core/`; put provider, process, memory and service-specific behavior in adapters. A general file task and a media task should use the same loop. Do not add account, billing or application-backend requirements to the standalone host.

## Local setup

Use Node.js 24.12+ with npm. Clone the repository, create a branch, then:

```sh
npm ci
npm run build
node dist/cli/main.js --help
```

Ordinary fixture tests do not need a real API key. Native execution tests on supported platforms may download pinned runtime archives and need the system `tar` utility. First-run preparation takes longer than a cache hit. Tests that require another OS may be skipped: report those skips explicitly.

Real model tasks use **your own** configured credentials and provider quota. Run them only when needed for the change. Never copy another person's environment file into a fixture.

## Making a change

- Keep one problem or coherent capability per PR. Explain the user-visible before/after behavior.
- Preserve the order: durable intent → execution → actual observation → evidence-based delivery.
- Keep unknown effects unknown until original-operation evidence resolves them. Do not make a test pass by replaying a potentially committed write or replacing a real receipt.
- Keep model token estimates separate from actual nullable usage. Provider changes need an explicit endpoint/model and validation boundary, not a claim of universal compatibility.
- Keep code files at or below 800 lines; split by responsibility when needed.
- Add regression coverage when behavior changes or a bug can recur. Docs-only changes need link, example and rendering checks, not unrelated native or paid runs.
- Use a clear commit message. Do not mix generated task outputs, local acceptance transcripts or unrelated formatting into the change.

## Validation

For code changes, run type checking, the affected behavior tests and the build:

```sh
npm run typecheck
node --experimental-strip-types --test tests/RELEVANT.test.ts
npm run build
git diff --check
```

`RELEVANT.test.ts` is a placeholder; choose the existing tests for the changed module. Use `npm test` for changes spanning the shared loop or multiple adapters. If a check cannot run, name the platform, missing prerequisite and unverified behavior rather than reporting success.

Before submitting a package-related change, check that `npm pack` contains the required assets and no credentials or session data. Packing prepares bundled native resources and is not needed for an ordinary docs fix.

## Documentation and translation

- `README.md` is the English entry point; `README.zh-CN.md` and `README.ja.md` contain the same usage, configuration and support boundaries.
- Update affected translations in the same PR, or clearly list any pending translation. Do not translate CLI flags, environment-variable names, JSON keys or file paths.
- Each language uses its matching architecture SVG. Text is generated from `scripts/generate-docs-assets.mjs`; editable standalone HTML is retained alongside the SVG exports in `docs/assets/`.
- Keep examples consistent with `src/config.ts` and `src/cli/main.ts`. Label features, platforms or checks that remain unverified.
- Record third-party artwork sources and preserve notices. An integration logo must not imply an unsupported provider, partnership or endorsement.

## Pull request checklist

Use the PR template to describe the problem, implementation, relevant issue, checks actually run and any remaining limits. For diagram or TUI changes, include a small screenshot or SVG preview. For recovery changes, explain what happens after a stop or crash and which original record proves the result.

Do not attach API keys, authorization headers, personal file contents or complete session databases. Include a minimal sanitized reproduction instead. `.local/`, `.env*`, generated runtime archives and task data stay out of commits.

Review feedback should address the code and its behavior. Be respectful, explain tradeoffs and leave room for questions. Maintainers may ask to split a broad PR or add a targeted regression before merging.

## Reporting sensitive issues

Do not put a credential leak or a working isolation escape in a public issue. Use GitHub's private vulnerability-reporting channel if the repository makes it available; otherwise open a report that only requests a private contact and contains no exploit details. Never post a key to request support.

## Upstream work

Keep dependency fixes distinct from local adaptations. Link upstream issues/PRs, identify any copied or adapted code and preserve its license. [Third-party notices](THIRD_PARTY_NOTICES.md) record the main dependencies, source runtime notices and artwork sources.
