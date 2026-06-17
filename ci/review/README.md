# CI Semantic Review — claude-code + opencode + agy

Three independent agentic CLIs run a semantic review on every Merge-Request
pipeline. They replace the removed `ocr-semantic-review` job.

## Why ocr was removed (2026-06-14)

`@alibaba-group/open-code-review` (ocr) ran an **agentic tool loop**. Over the
Bifrost anthropic wire it never accepted the model's `tool_use`, so it re-prompted
*"You did not successfully call any tools. Please try again or use task_done"*
**forever**. One day: **13.390** requests with `stop_reason=tool_calls` ignored,
**~100M tokens at 13:00 alone** — it drained the Claude subscription twice. The
model was fine; the **unbounded loop** was the defect. A max-iteration cap would
only be a band-aid, so ocr was replaced by a design that **structurally cannot run
away**.

## Coding-Grundsätze

Every reviewer is fed `ci/review/review-guidelines.md` as part of its prompt, so it
checks the diff against **our** project doctrine (fail-loud, immutability, no
swallow-und-log, the security checklist, …) — not generic defaults. Edit that file
to evolve the standards; override the path with `REVIEW_GUIDELINES_FILE`.

## How it's safe

`llm_review.sh` runs each engine **single-shot**: the full MR diff goes into the
prompt, the engine answers once. There is **no agentic re-prompt loop**, so the
"call a tool forever" failure mode cannot exist. On top:

| Guard | claude-review | opencode-review | agy-review |
|-------|---------------|-----------------|-----------|
| Single-shot (no loop) | ✓ | ✓ (`opencode run` terminates) | ✓ (`agy -p` prints + exits) |
| Read-only | MCP off + mutating tools disallowed | single-shot, no write step | `--sandbox` |
| Wall-clock | `timeout 600s` | `timeout 600s` | `timeout 600s` + `--print-timeout` |
| Fail-loud | crash on no-findings / HTTP≠201; CRITICAL → exit 1 blocks MR | | |

## Credential-Modell & Trust-Boundary

The jobs inject **no** API keys and use no GitLab secret variables for the LLM
auth — the CLIs are **already authenticated on the runner host**
(`bootstrap-shell-1`):

| Engine | Login on the runner |
|--------|---------------------|
| `claude` | OAuth subscription in `~/.claude` (`oauthAccount`) |
| `opencode` | Bifrost provider in `~/.config/opencode/opencode.json` → `bifrost/cx/gpt-5.5-review` (gateway, no per-call balance) |
| `agy` | Antigravity Google OAuth token in `~/.gemini/antigravity-cli/` |

The only GitLab CI variable used is the existing **`REVIEWDOG_GITLAB_API_TOKEN`**
(api-scope, to POST the MR note).

> ⚠ **Diese Logins sind kein "no credentials" — sie liegen als Dateien im
> Runner-`$HOME`.** Auf einem **shell executor** läuft jede Pipeline als der
> Runner-User und kann diese Dateien lesen; eine MR kontrolliert ihre eigene
> `.gitlab-ci.yml` und könnte die Tokens exfiltrieren. Die Sicherheit kommt daher
> **nicht** aus der Job-Definition, sondern aus zwei Schranken:
>
> 1. **Wer die Pipeline starten darf.** `workflow.rules` lässt die Pipeline nur
>    für MRs laufen, deren Quell-Branch **im kanonischen Projekt** liegt
>    (`CI_MERGE_REQUEST_SOURCE_PROJECT_ID == CI_MERGE_REQUEST_PROJECT_ID`) — also
>    von Committers mit Push-Recht, **nie von einem externen Fork**.
> 2. **Runner-Isolation.** Der `xinfty-shell`-Runner sollte **dediziert** sein und
>    nur nicht-kritische, ToS-konforme Accounts tragen (siehe Antigravity-Hinweis
>    unten). Wer Push-Recht auf das Projekt hat, ist gegenüber diesen Tokens
>    ohnehin im Trust-Boundary.
>
> Für stärkere Isolation: pro-Job-Credentials aus einem Vault statt persistenter
> `$HOME`-Logins, oder ein Container-Executor mit nur zur Laufzeit gemounteten
> Secrets.

> ⚠ **Antigravity ToS:** automated use of a Google Antigravity account can be
> banned/shadow-banned. Use an established, non-critical account.

## Runner prerequisites

All three CLIs must be installed **and logged in** on every runner tagged
`xinfty-shell`:

- `claude` — `/xinfty/srv/node/v25.2.1/bin/claude` (override via `CLAUDE_BIN`)
- `opencode` — `/xinfty/srv/node/v25.2.1/bin/opencode` (override via `OPENCODE_BIN`)
- `agy` — `~/.local/bin/agy` + `~/.gemini/antigravity-cli/` (override via `AGY_BIN`)

To add agy to a new runner: copy the `agy` binary and the `~/.gemini/antigravity-cli/`
(+ `~/.gemini/antigravity/`) login dir from a logged-in host, or run `agy` once
interactively to log in.

## Optional tuning (model selection only — no secrets)

| Variable | Default | Meaning |
|----------|---------|---------|
| `CLAUDE_REVIEW_MODEL` | `sonnet` | claude model alias |
| `OPENCODE_REVIEW_MODEL` | `bifrost/cx/gpt-5.5-review` | `provider/model` (Bifrost provider in the runner's opencode.json) |
| `AGY_PRINT_TIMEOUT` | `540s` | agy CLI-internal print-mode timeout |
| `REVIEW_WALL_SECONDS` | `600` | wall-clock per engine call |
| `REVIEW_DIFF_MAX_BYTES` | `200000` | diff truncation guard (reported in the note, never silent) |
