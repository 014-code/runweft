# Report demo

This is a real model-driven Runweft CLI task, captured on Windows x64 on
2026-12-08. The model was `doubao-seed-2-1-pro-260628`; credentials are not included.

The agent read the CSV and script, observed the script's real exit-4 diagnostic,
corrected the invocation with `--correct`, read the resulting report and completed
independent delivery review. The result was 3 items, total 240, exit code 0.
Input files were checked against the agent's original read observations and were
unchanged. The report is an actual file, not model-written sample output.

```sh
node dist/cli/main.js run --cwd examples/report-demo --prompt-file examples/report-demo/task.txt --no-memory
```

Run this from the repository root after building and configuring your own API key.
The model chooses tool calls; a new run can take a different route or wording.
`output/` is generated locally and excluded from Git.

![Actual Runweft CLI output](../../docs/assets/terminal-report-demo.png)

[Original terminal text](terminal.txt)

The image is a screenshot of the actual CLI stdout/stderr replayed in xterm.js
for capture. Terminal chrome and the exit-code caption were added for legibility;
model commentary and final text were not rewritten. No local paths, API keys,
request headers, session databases or runtime caches are included.
