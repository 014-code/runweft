# Report demo

A real model-driven Windows task captured directly from Windows Terminal on
2026-12-11, using Runweft's interactive TUI. The model was
`doubao-seed-2-1-pro-260628`; credentials and session databases are not included.

The agent reads the CSV and script, observes an intentional invocation error,
corrects it with `--correct`, verifies the generated report and registers the
artifact. The actual report contains **3 items, total 240**. Inputs stay unchanged.
The script intentionally rejects calls without the flag so the example exercises
recovery from a concrete tool error.

## Interactive TUI

Build and configure your model, then start from the repository root:

```sh
node dist/cli/main.js --cwd examples/report-demo --no-memory
```

Paste [the task](task.txt) and press Enter. Ctrl+O expands tool calls and available
result details; PageUp/PageDown scroll; Ctrl+C stops a task; `/exit` quits.

![Native Runweft TUI running the report task](../../docs/assets/terminal-report-demo.png)

The image directly captures the native terminal during execution, with expanded
tool history and the actual report readback. The footer is still checking the
result at capture time; the task subsequently completed. It is not an output
replay, HTML mockup or redrawn terminal. Only window bounds were cropped.
The final delivery required an explicit evidence-pointer clarification after a
model verification mismatch; the corrected report was not regenerated.

## Non-interactive CLI

```sh
node dist/cli/main.js run --cwd examples/report-demo --prompt-file examples/report-demo/task.txt --no-memory
```

This command prints plain execution logs instead of opening the TUI. A new model
run may choose different calls or wording. `output/` is generated locally and
ignored by Git. [Expected report](report.expected.json) · [Committed-event task transcript](terminal.txt)
