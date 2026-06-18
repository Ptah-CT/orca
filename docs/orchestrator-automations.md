# Orchestrator Automations (static/dynamic)

## Problem

Automations require a concrete git project + branch up front (`resolveAutomationRunTarget`
fails with `skipped_unavailable` when there is no repo, and the agent only ever launches
inside a worktree). For webhook-driven use the project and branch must be able to stay
**empty**: a single inbound webhook should reach an automation that does not yet know which
repo/branch to touch. Parsing the webhook payload in Orca is the wrong layer — we want an
**orchestrator agent** that resolves (and if needed creates) repo/branch/worktree at runtime
from its own context.

Issue: `database:8080/xinfty/orca/-/work_items/15`.

## What already exists (no work)

- **Static anchor.** The webhook server routes `POST /webhook/<automationId>`; the automation
  id *is* the unique per-automation webhook id (`src/main/webhooks/webhook-server.ts`).
- **Static + dynamic prompt.** `composeAutomationDispatchPrompt`
  (`src/shared/automation-webhook.ts`) fences the dynamic webhook body into the static
  automation prompt with a per-run boundary. The orchestrator's *dynamic resolution* (DoD 3)
  is therefore the **agent's** runtime job via its prompt + `orca`/`glab` tools — Orca does
  not parse payloads.
- **Folder launch.** `createManagedWorktree` already launches the startup agent inside a
  `repo.kind==='folder'` directory (the `isFolderRepo` branch) via `createTerminal`. The
  headless `new_per_run` dispatcher already calls `createManagedWorktree`.

## Design

A new workspace mode `'orchestrator'`. An orchestrator automation keeps **project + branch
empty** in its definition. At dispatch Orca resolves a **configurable working directory**
(default under `workspaceDir`), ensures a managed **folder repo** over it, and runs the agent
there through the existing folder-repo `createManagedWorktree` path. The agent then resolves
or creates the real git worktrees itself.

### Scope (operator decision, auctor 2026-06-18)

- This MR ships the **code capability** only. Wiring the live GitLab webhook on node1 and the
  live run-log verification (DoD 4+5) are left to deploy/operator — node1 `orca-data.json` is
  read-only from this worktree.
- The orchestrator runs in a folder workspace over a configurable dir (operator-approved
  realization of "configurable working directory without a worktree"; a truly worktree-free
  launch would be a large invasive new execution path).

### Pieces

1. **Types / settings** (`src/shared`)
   - `AutomationWorkspaceMode` gains `'orchestrator'`.
   - `GlobalSettings.orchestratorWorkingDir?: string | null` (null → default
     `<workspaceDir>/.orca-orchestrator`).
   - Pure helpers: `isOrchestratorAutomation`, `resolveOrchestratorWorkingDir`
     (`src/shared/automation-orchestrator.ts`).

2. **Run target** (`src/main/automations/run-target-resolution.ts`)
   - For orchestrator mode return `{ ok: true, orchestrator: true, cwd }` (no `repo`); `cwd`
     is the resolved working dir from settings. Repo provisioning is async and happens in the
     dispatch entry points.

3. **Provisioning** (runtime)
   - `ensureOrchestratorFolderRepo()`: mkdir the working dir if missing, idempotent
     `addRepo(dir,'folder')` with a stable managed display name, return the repo.
   - Exposed to the renderer via an RPC/IPC so both dispatch paths share it.

4. **Dispatch**
   - Headless (`src/main/index.ts`): orchestrator → ensure folder repo → `createManagedWorktree`
     (folder, `new_per_run`-style) with `startupAgent`/`startupPrompt`.
   - Renderer (`useAutomationDispatchEvents`): orchestrator → ensure folder repo (IPC) → reuse
     the `new_per_run` `createWorktree` branch on that repo.

5. **Create surface**
   - RPC (`automations.ts`) + CLI (`handlers/automations.ts`) accept `workspaceMode:
     'orchestrator'` with empty project; persist `projectId:''`, `runContext:null`,
     `baseBranch:null`.

6. **GUI**
   - Settings: a field for the orchestrator working directory (next to GitLab auto-start) —
     shipped.
   - Create dialog: **deferred**. node1 (the deployment target) runs serve mode and
     orchestrator automations are created via `orca automations create --workspace-mode
     orchestrator`. The renderer dispatch path already *runs* orchestrator automations, so a
     CLI-created one works with the desktop app open; a create-dialog toggle is a follow-up to
     avoid risky changes across the create dialog's validation/runContext/save-gating paths.

### Non-goals

- No webhook-payload parsing in Orca (kept generic; the agent reads the fenced body).
- No replacement of the `gitlabAutoStart` poller (the parallel-vs-replace operational decision
  is deferred to deploy per DoD 4).
- No new worktree-free terminal path.

## Edge cases

- Working dir missing → created (`mkdir -p`) before `addRepo`.
- Folder repo already registered → `addRepo` is idempotent (returns existing by path).
- Precheck: orchestrator runs (webhook/manual) skip precheck; if present it runs in `cwd`.
- The managed folder repo is visible in the projects list by design (orchestrator runs are
  inspectable in the sidebar).
