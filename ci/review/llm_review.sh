#!/usr/bin/env bash
# ============================================================================
# Shared single-shot LLM code-review runner for GitLab MR pipelines.
#
# Replaces the `ocr-semantic-review` job, removed 2026-06-14 after a tool-call
# loop runaway drained the Claude subscription: ocr re-prompted the model
# ("You did not successfully call any tools. Please try again or use task_done")
# FOREVER, because over the Bifrost anthropic wire it never accepted the model's
# tool_use — 13.390 such requests in one day (stop_reason=tool_calls, 100M tokens
# at 13:00 alone). The model was fine; the agentic loop was the defect.
#
# DESIGN — structurally CANNOT run away (User-Direktive 2026-06-14,
# "eine max iteration ist ein pflaster, wir müssen den rootcause beheben"):
#   * SINGLE-SHOT: the full MR diff goes INTO the prompt; the engine answers once.
#     There is no agentic re-prompt loop, so the "call a tool forever" failure
#     mode cannot exist. Read-only tools stay enabled for optional context, but
#     the run is bounded by HARD ceilings below, not by a retry counter.
#   * OWN KEY per engine: each reviewer authenticates with its OWN dedicated
#     GitLab CI key (isoliertes, attribuierbares Billing) — NEVER the shared
#     subscription or the Bifrost `good`-combo route that caused the drain.
#   * HARD CEILINGS (belt + suspenders) — KEIN $-Budget-Flag (die Runner-Logins
#     sind nicht metered); die Schranken sind strukturell:
#       - all: a wall-clock `timeout` around the engine call.
#       - all: read-only mode (no edit/write/push tool can fire).
#       - all: single-shot shape — one prompt, one answer, no agent/retry loop.
#   * FAIL-LOUD (Repo-Doktrin): engine crash / no parseable findings / HTTP!=201
#     CRASH the job (kein stilles exit 0). A CRITICAL finding -> exit 1 blocks MR.
#
# Usage:  ci/review/llm_review.sh <claude|opencode|agy>
#
# NO API keys / credentials: the CLIs are already authenticated on the runner
# (claude=OAuth subscription, opencode=OPENCODE_API_KEY env, agy=Antigravity OAuth).
#
# Required env (set by the GitLab job):
#   BASE_SHA / HEAD_SHA ......... or CI_MERGE_REQUEST_DIFF_BASE_SHA / CI_COMMIT_SHA
#   CI_API_V4_URL, CI_PROJECT_ID, CI_MERGE_REQUEST_IID ... GitLab MR context
#   REVIEWDOG_GITLAB_API_TOKEN .. api-scope token to POST the MR note
# Optional per engine (model selection only — no secrets):
#   claude:   CLAUDE_REVIEW_MODEL (default sonnet)
#   opencode: KEIN Modell-Env — nutzt opencodes Default-Modell aus der Runner-
#             Config (~/.config/opencode). OPENCODE_REVIEW_MODEL nur optionaler Override.
#   agy:      AGY_PRINT_TIMEOUT (default 540s), AGY_BIN
# Optional:
#   REVIEW_WALL_SECONDS (default 600) ... hard wall-clock per engine call
#   REVIEW_DIFF_MAX_BYTES (default 200000) ... diff truncation guard (loud, not silent)
# ============================================================================
set -euo pipefail

ENGINE="${1:?usage: llm_review.sh <claude|opencode|agy>}"
# Validate the engine VALUE up front — before WORKDIR/git/diff work runs — so an
# unknown engine fails fast instead of doing setup it will throw away.
case "${ENGINE}" in
  claude | opencode | agy) ;;
  *)
    echo "[review] FEHLER: unbekannte Engine '${ENGINE}' (erlaubt: claude|opencode|agy)" >&2
    exit 1
    ;;
esac
WALL="${REVIEW_WALL_SECONDS:-600}"
DIFF_MAX="${REVIEW_DIFF_MAX_BYTES:-200000}"
WORKDIR="${CI_PROJECT_DIR:-$PWD}/.llm-review-${ENGINE}"
mkdir -p "${WORKDIR}"

CLAUDE_BIN="${CLAUDE_BIN:-/xinfty/srv/node/v25.2.1/bin/claude}"
OPENCODE_BIN="${OPENCODE_BIN:-/xinfty/srv/node/v25.2.1/bin/opencode}"

log() { echo "[review:${ENGINE}] $*" >&2; }
die() { echo "[review:${ENGINE}] FEHLER: $*" >&2; exit 1; }

# ── 1. MR context ──────────────────────────────────────────────────────────
BASE_SHA="${BASE_SHA:-${CI_MERGE_REQUEST_DIFF_BASE_SHA:-}}"
HEAD_SHA="${HEAD_SHA:-${CI_COMMIT_SHA:-HEAD}}"
[ -n "${BASE_SHA}" ] || die "BASE_SHA / CI_MERGE_REQUEST_DIFF_BASE_SHA fehlt — MR-Umgebung kaputt."
# Per-Reviewer-Identität: jede Engine postet unter IHREM eigenen Service-Account
# (MR_NOTE_TOKEN, vom Job gesetzt: claude/opencode/antigravity — Service-Accounts
# group_3, bot=true). Fallback auf den geteilten reviewdog-Bot, falls eine Engine
# (noch) keinen eigenen Token hat. So sind Findings attribuierbar UND als Bot erkennbar.
NOTE_TOKEN="${MR_NOTE_TOKEN:-${REVIEWDOG_GITLAB_API_TOKEN:-}}"
[ -n "${NOTE_TOKEN}" ] || die "weder MR_NOTE_TOKEN noch REVIEWDOG_GITLAB_API_TOKEN gesetzt — MR-Note nicht postbar."

log "Review ${BASE_SHA}..${HEAD_SHA} (single-shot, wall=${WALL}s)"
git fetch --unshallow 2>/dev/null || git fetch origin 2>/dev/null || true

# ── 2. Diff (bounded — truncation is LOUD, never a silent drop) ─────────────
DIFF_FILE="${WORKDIR}/diff.patch"
git diff --no-color "${BASE_SHA}" "${HEAD_SHA}" > "${DIFF_FILE}" || die "git diff fehlgeschlagen."
DIFF_BYTES=$(wc -c < "${DIFF_FILE}")
TRUNC_NOTE=""
if [ "${DIFF_BYTES}" -gt "${DIFF_MAX}" ]; then
  head -c "${DIFF_MAX}" "${DIFF_FILE}" > "${DIFF_FILE}.cut" && mv "${DIFF_FILE}.cut" "${DIFF_FILE}"
  TRUNC_NOTE=" (diff auf ${DIFF_MAX} bytes von ${DIFF_BYTES} gekürzt — sehr großer MR)"
  log "WARN: Diff gekürzt ${DIFF_BYTES} -> ${DIFF_MAX} bytes."
fi
if [ ! -s "${DIFF_FILE}" ]; then
  log "leerer Diff — nichts zu reviewen."
  exit 0
fi

# ── 3. Prompt (the engine MUST emit ONE fenced ```json findings block) ──────
read -r -d '' INSTRUCTION <<'PROMPT' || true
Du bist ein strenger, sachlicher Code-Reviewer für einen Merge-Request. Analysiere
den unten angehängten Unified-Diff. Bewerte NUR geänderte/neue Zeilen. Fokus:
Korrektheit, Sicherheit (Secrets, Injection, Path-Traversal, Auth), Fehlerbehandlung,
Race-Conditions, fehlende Tests bei neuem Verhalten. Keine Stil-Nitpicks.

Antworte mit GENAU EINEM fenced JSON-Block (```json … ```) und sonst NICHTS davor/danach.
Schema:
{
  "summary": {"files_reviewed": <int>, "comments": <int>},
  "comments": [
    {"file": "<pfad>", "line": <int>, "severity": "CRITICAL|HIGH|MEDIUM|LOW|INFO", "message": "<knapp, konkret>"}
  ]
}
SEVERITY-EICHUNG (HARTE REGELN — CRITICAL und HIGH BLOCKIEREN den MR automatisch):
- CRITICAL: echte Sicherheitslücke oder Daten-/Korrektheitsverlust, IM DIFF belegbar.
- HIGH: klarer Bug/Korrektheitsfehler, der DIREKT aus den geänderten Zeilen folgt und
  den du konkret zitieren kannst.
- Bist du dir nicht sicher, oder hängt das Urteil von Code AUSSERHALB des Diffs ab,
  dann MAXIMAL MEDIUM. Lieber MEDIUM/LOW als ein falsches HIGH.

DU FÜHRST KEINEN CODE AUS und siehst NUR den Diff, nicht die ganzen Dateien:
- Behaupte NIEMALS ein Laufzeit-/Testergebnis ("dieser Assert schlägt fehl",
  "der Test bricht ab", "das wirft zur Laufzeit"), das du nicht ALLEIN aus den
  Diff-Zeilen zwingend ableiten kannst. Eine Hilfsfunktion, Fixture, ein Wrapper
  oder eine System-/Prompt-Schicht kann den Wert außerhalb des Diffs erzeugen.
- Ein Substring-Assert (z.B. `assert "X" in obj["content"]`) ist NUR dann ein Bug,
  wenn du im Diff siehst, dass `obj["content"]` exakt gesetzt wird und "X" nicht
  enthält. Siehst du die Belegung nicht, ist es KEIN HIGH/CRITICAL.
- Solche unbelegten Vermutungen, wenn überhaupt, als LOW/INFO mit explizitem
  "nicht aus dem Diff verifizierbar"-Hinweis — NIE als HIGH/CRITICAL.

Keine Findings -> "comments": [].
PROMPT

# Why: the documented coding doctrine lives in review-guidelines.md next to this
# script. Append it to the instruction so EVERY engine actually grades against it
# (claude/agy read PROMPT_FILE, opencode reads INSTRUCTION directly) instead of it
# being docs the run never sees. Override via REVIEW_GUIDELINES_FILE; a missing
# file is non-fatal — the inline severity rules above still apply.
GUIDELINES_FILE="${REVIEW_GUIDELINES_FILE:-$(dirname "${BASH_SOURCE[0]}")/review-guidelines.md}"
if [ -s "${GUIDELINES_FILE}" ]; then
  INSTRUCTION="${INSTRUCTION}

--- CODING-GRUNDSÄTZE (bewerte den Diff GEGEN diese; ein Verstoß ist ein Finding) ---
$(cat "${GUIDELINES_FILE}")"
fi

PROMPT_FILE="${WORKDIR}/prompt.txt"
{ printf '%s\n\n--- UNIFIED DIFF ---\n' "${INSTRUCTION}"; cat "${DIFF_FILE}"; } > "${PROMPT_FILE}"

# ── 4. Engine dispatch (single-shot, runner's own CLI login, read-only) ─────
# No credentials are injected here: the CLIs are already authenticated on the
# runner (claude=OAuth/subscription in ~/.claude, opencode=OPENCODE_API_KEY env,
# agy=Antigravity OAuth in ~/.gemini/antigravity-cli). The runaway-safety is the
# SINGLE-SHOT shape + read-only + wall-clock `timeout` — not a per-call key.
RAW_OUT="${WORKDIR}/engine.out"

run_claude() {
  [ -x "${CLAUDE_BIN}" ] || die "claude nicht gefunden: ${CLAUDE_BIN}"
  # Uses the runner's EXISTING claude login (~/.claude) — no key injected, no HOME
  # override. `plan` permission-mode is read-only by design; --no-session-persistence
  # keeps the shared home clean; the wall `timeout` is the bound. json envelope ->
  # {"result": "<final text>", ...}.
  log "claude -p (model=${CLAUDE_REVIEW_MODEL:-sonnet}, plan/read-only, login=runner)"
  # CLEAN CONTEXT: a single-shot review only needs the diff (already in the prompt).
  # Run in a throwaway cwd OUTSIDE the repo and with MCP DISABLED, otherwise claude
  # loads the repo's project context — CLAUDE.md and especially `.mcp.json` (dozens
  # of MCP servers: hostinger/gitnexus/agentmemory/mindos/context7 …). In the runner's
  # full env those servers actually connect and their tool schemas bloat the context
  # to "Prompt is too long" (the real CI breaker). --strict-mcp-config + empty config
  # ignores every other MCP source; the temp cwd avoids project CLAUDE.md/.claude.
  local claude_cwd; claude_cwd=$(mktemp -d)
  local resp rc=0
  # NOT --permission-mode plan: in plan mode claude emits its output via an
  # ExitPlanMode tool call and leaves `result` EMPTY (→ "keine parsebaren Findings").
  # Instead disallow every mutating/shell/web tool so the run is read-only and claude
  # just answers from the inline diff.
  resp=$( cd "${claude_cwd}" && timeout "${WALL}" "${CLAUDE_BIN}" -p \
      --model "${CLAUDE_REVIEW_MODEL:-sonnet}" \
      --output-format json \
      --strict-mcp-config --mcp-config '{"mcpServers":{}}' \
      --disallowedTools "Bash Edit Write MultiEdit NotebookEdit WebFetch WebSearch" \
      --no-session-persistence \
      < "${PROMPT_FILE}" 2>"${WORKDIR}/claude.stderr") || rc=$?
  rm -rf "${claude_cwd}"
  if [ "${rc}" -ne 0 ]; then
    echo "[review:claude] claude exit ${rc} — stderr:" >&2
    tail -40 "${WORKDIR}/claude.stderr" >&2
    echo "[review:claude] stdout(head):" >&2; head -c 600 <<<"${resp}" >&2; echo >&2
    die "claude exit ${rc} (timeout/crash) — fail-loud, kein stilles Review."
  fi
  # claude may also return an in-band error envelope (is_error:true, e.g. "Prompt is
  # too long") with exit 0 — surface it loud instead of treating the error text as the
  # review result.
  if printf '%s' "${resp}" | python3 -c 'import sys,json; sys.exit(0 if json.load(sys.stdin).get("is_error") else 1)' 2>/dev/null; then
    echo "[review:claude] claude in-band error:" >&2; head -c 400 <<<"${resp}" >&2; echo >&2
    die "claude meldete is_error (z.B. Prompt zu lang) — fail-loud."
  fi
  printf '%s' "${resp}" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("result",""))' > "${RAW_OUT}" \
      || die "claude-Antwort kein JSON-Envelope."
}

run_opencode() {
  [ -x "${OPENCODE_BIN}" ] || die "opencode nicht gefunden: ${OPENCODE_BIN}"
  # MODELL kommt aus opencodes DEFAULT-Modell in der Runner-Config
  # (~/.config/opencode/opencode.json) — NICHT mehr aus der Pipeline (User-Direktive
  # 2026-06-15: "nur über opencode default model, nie über die pipeline — viel
  # einfacher zu managen"). Modellwechsel = EINE Datei auf dem Runner, kein Repo-Touch.
  # Kein Wegwerf-XDG-Override mehr -> opencode liest die echte Runner-Config (Bifrost-
  # Provider + default model). Optionaler expliziter Override nur, wenn OPENCODE_REVIEW_MODEL
  # ausdrücklich gesetzt ist (Default: leer = Runner-Default).
  local model_args=()
  [ -n "${OPENCODE_REVIEW_MODEL:-}" ] && model_args=(-m "${OPENCODE_REVIEW_MODEL}")
  log "opencode run (default-model aus Runner-Config${OPENCODE_REVIEW_MODEL:+, override=${OPENCODE_REVIEW_MODEL}}, single-shot)"
  # stderr NICHT verschlucken (der frühere 2>/dev/null verbarg den Crash-Grund) ->
  # in WORKDIR loggen und bei Fehler laut ausgeben.
  # `cmd || rc=$?` (NOT `if ! cmd`): the `!` would invert the status, so `$?` in the
  # then-block always read 0 and the error logged the wrong exit code on timeout/crash.
  local rc=0
  timeout "${WALL}" "${OPENCODE_BIN}" run "${INSTRUCTION}" \
        -f "${DIFF_FILE}" \
        "${model_args[@]}" \
        > "${RAW_OUT}" 2>"${WORKDIR}/opencode.stderr" || rc=$?
  if [ "${rc}" -ne 0 ]; then
    echo "[review:opencode] opencode exit ${rc} — stderr:" >&2
    tail -30 "${WORKDIR}/opencode.stderr" >&2
    die "opencode exit ${rc} (timeout/crash) — fail-loud, kein stilles Review."
  fi
}

run_agy() {
  # "agy" = the Antigravity CLI (its own binary). Uses the runner's EXISTING
  # Antigravity OAuth login (~/.gemini/antigravity-cli) — no key injected. `-p`
  # print mode reads the prompt from stdin and prints plain text. The CLI-internal
  # --print-timeout plus the outer wall `timeout` bound it; --sandbox restricts the
  # terminal so a review can never mutate the tree.
  # NOTE: automated Antigravity (Google OAuth) use carries a ToS ban risk — see
  # ci/review/README.md. The login is provisioned on the runner, not in CI.
  local agy="${AGY_BIN:-/home/auctor/.local/bin/agy}"
  [ -x "${agy}" ] || die "agy nicht gefunden: ${agy} (Binary + ~/.gemini/antigravity-cli auf dem Runner provisionieren)."
  log "agy -p (single-shot, sandbox, login=runner)"
  # stderr NICHT verschlucken (das frühere 2>/dev/null verbarg den Crash-Grund) ->
  # in WORKDIR loggen und bei Fehler laut ausgeben (wie run_opencode).
  # `cmd || rc=$?` (NOT `if ! cmd`): the `!` would invert the status, so `$?` in the
  # then-block always read 0 and the error logged the wrong exit code on timeout/crash.
  local rc=0
  timeout "${WALL}" "${agy}" -p --sandbox --print-timeout "${AGY_PRINT_TIMEOUT:-540s}" \
        < "${PROMPT_FILE}" \
        > "${RAW_OUT}" 2>"${WORKDIR}/agy.stderr" || rc=$?
  if [ "${rc}" -ne 0 ]; then
    echo "[review:agy] agy exit ${rc} — stderr:" >&2
    tail -30 "${WORKDIR}/agy.stderr" >&2
    die "agy exit ${rc} (timeout/crash) — fail-loud, kein stilles Review."
  fi
}

# ENGINE-Wert ist oben schon validiert; der `*)`-Arm bleibt als Fail-Loud-Schutz,
# falls die obige Liste je eine Engine bekommt, die hier im Dispatch vergessen wird.
case "${ENGINE}" in
  claude)   run_claude ;;
  opencode) run_opencode ;;
  agy)      run_agy ;;
  *) die "Engine '${ENGINE}' oben validiert, aber im Dispatch nicht behandelt — Bug." ;;
esac

# ── 5. Extract the findings JSON (fail-loud if none) ────────────────────────
FINDINGS_FILE="${WORKDIR}/findings.json"
python3 - "${RAW_OUT}" "${FINDINGS_FILE}" <<'PY' || die "keine parsebaren Findings in der Engine-Antwort (fail-loud)."
import json, re, sys
raw = open(sys.argv[1], encoding="utf-8", errors="replace").read()
# Strip ANSI so opencode's formatted output doesn't poison the JSON.
raw = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", raw)
def try_load(s):
    try:
        o = json.loads(s)
        return o if isinstance(o, dict) and "comments" in o else None
    except Exception:
        return None
obj = None
# Prefer the LAST fenced ```json block.
blocks = re.findall(r"```(?:json)?\s*(\{.*?\})\s*```", raw, re.DOTALL)
for b in reversed(blocks):
    obj = try_load(b)
    if obj is not None:
        break
# Fallback: the whole text is a JSON object.
if obj is None:
    obj = try_load(raw.strip())
# Fallback: the largest brace-balanced span.
if obj is None:
    starts = [m.start() for m in re.finditer(r"\{", raw)]
    for st in starts:
        depth = 0
        for i in range(st, len(raw)):
            if raw[i] == "{": depth += 1
            elif raw[i] == "}":
                depth -= 1
                if depth == 0:
                    obj = try_load(raw[st:i+1])
                    break
        if obj is not None:
            break
if obj is None:
    sys.exit(1)
obj.setdefault("summary", {})
obj.setdefault("comments", [])
json.dump(obj, open(sys.argv[2], "w", encoding="utf-8"))
PY

# ── 6. Build + POST the MR note (fail-loud on HTTP!=201) ────────────────────
NOTE_BODY=$(python3 - "${FINDINGS_FILE}" "${ENGINE}" "${TRUNC_NOTE}" <<'PY'
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
engine, trunc = sys.argv[2], sys.argv[3]
s = d.get("summary", {}); comments = d.get("comments", []) or []
title = {"claude": "🟣 claude-code", "opencode": "🟠 opencode", "agy": "🔵 agy (antigravity)"}.get(engine, engine)
lines = [f"## {title} — Semantisches Code-Review",
         f"**Dateien:** {s.get('files_reviewed','?')} · **Findings:** {len(comments)}{trunc}", ""]
if not comments:
    lines.append("✅ Keine Findings. LGTM.")
else:
    order = {"CRITICAL":0,"HIGH":1,"MEDIUM":2,"LOW":3,"INFO":4}
    for c in sorted(comments, key=lambda c: order.get(str(c.get("severity","INFO")).upper(),5)):
        loc = f"`{c.get('file','?')}:{c.get('line','?')}`"
        lines.append(f"- **{str(c.get('severity','INFO')).upper()}** {loc}: {c.get('message','')}")
print("\n".join(lines))
PY
)

RESP="${WORKDIR}/note-resp.json"
HTTP_CODE=$(curl --silent --show-error --output "${RESP}" --write-out '%{http_code}' \
  --request POST \
  --header "PRIVATE-TOKEN: ${NOTE_TOKEN}" \
  --header "Content-Type: application/json" \
  --data "{\"body\": $(printf '%s' "${NOTE_BODY}" | python3 -c 'import sys,json; print(json.dumps(sys.stdin.read()))')}" \
  "${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/merge_requests/${CI_MERGE_REQUEST_IID}/notes")
if [ "${HTTP_CODE}" != "201" ]; then
  echo "[review:${ENGINE}] FEHLER: MR-Note-POST gab HTTP ${HTTP_CODE} (erwartet 201). Body:" >&2
  cat "${RESP}" >&2; echo >&2
  exit 1
fi
python3 -c "import json;print('[review:${ENGINE}] MR-Note gepostet, ID:', json.load(open('${RESP}')).get('id','?'))"

# ── 7. Gate: CRITICAL + HIGH findings block the MR ──────────────────────────
# User-Direktive 2026-06-15: JEDES HIGH oder CRITICAL eines Reviewers blockiert
# den MR (naives Gate, KEINE Konsens-/Verify-Schicht — die wäre ein Pflaster über
# einem halluzinierenden Reviewer). Halluzinationen werden an der WURZEL behoben:
# der Reviewer darf unverifizierbare Laufzeit-/Test-Behauptungen gar nicht erst als
# HIGH/CRITICAL ausgeben (siehe Prompt-Härtung in Schritt 3). MEDIUM/LOW/INFO
# posten als Kommentar, blockieren nicht.
python3 - "${FINDINGS_FILE}" "${ENGINE}" <<'PY'
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
BLOCKING = {"CRITICAL", "HIGH"}
blockers = [c for c in d.get("comments", []) if str(c.get("severity","")).upper() in BLOCKING]
if blockers:
    for c in blockers:
        print(f"[review:{sys.argv[2]}] BLOCK {str(c.get('severity','')).upper()} "
              f"{c.get('file','?')}:{c.get('line','?')} — {c.get('message','')}", file=sys.stderr)
    print(f"[review:{sys.argv[2]}] {len(blockers)} CRITICAL/HIGH-Finding(s) — MR BLOCKIERT.", file=sys.stderr)
    sys.exit(1)
print(f"[review:{sys.argv[2]}] keine CRITICAL/HIGH-Findings.")
PY
