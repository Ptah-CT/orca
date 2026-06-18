import type { Automation, AutomationCreateInput } from './automations-types'

/** Display name of the managed folder repo Orca provisions to host orchestrator
 *  automation runs. Stable so the repo is created once and reused. */
export const ORCHESTRATOR_FOLDER_REPO_NAME = 'Orchestrator'

/** Subdirectory under `workspaceDir` used as the default orchestrator working
 *  directory when no explicit `orchestratorWorkingDir` is configured. */
export const DEFAULT_ORCHESTRATOR_DIR_NAME = '.orca-orchestrator'

/** True when the automation runs as an orchestrator: project + branch stay empty
 *  and the agent runs in a managed folder workspace, resolving real worktrees at
 *  runtime (issue #15). */
export function isOrchestratorAutomation(
  automation: Pick<Automation, 'workspaceMode'> | Pick<AutomationCreateInput, 'workspaceMode'>
): boolean {
  return automation.workspaceMode === 'orchestrator'
}

/** Cross-platform absolute-path check that avoids importing node `path` into
 *  shared code: POSIX `/…`, Windows drive `C:\…`/`C:/…`, and UNC `\\…`. */
export function isAbsoluteWorkingDir(candidate: string): boolean {
  return (
    candidate.startsWith('/') || candidate.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(candidate)
  )
}

/** Resolve the working directory for orchestrator automations. Uses the explicit
 *  `orchestratorWorkingDir` setting when it is a non-empty absolute path,
 *  otherwise a `.orca-orchestrator` subdir of `workspaceDir`. Path joining
 *  mirrors getDefaultWorkspaceDir so it stays correct on Windows and POSIX
 *  without importing node `path`. A relative explicit value is ignored (not
 *  returned) so the resolved cwd is always absolute — it flows to the precheck
 *  runner and folder-repo provisioning, both of which require an absolute path. */
export function resolveOrchestratorWorkingDir(args: {
  orchestratorWorkingDir?: string | null
  workspaceDir: string
}): string {
  const explicit =
    typeof args.orchestratorWorkingDir === 'string' ? args.orchestratorWorkingDir.trim() : ''
  if (explicit.length > 0 && isAbsoluteWorkingDir(explicit)) {
    return explicit
  }
  const base = args.workspaceDir
  const separator = base.includes('\\') ? '\\' : '/'
  const trimmedBase = base.replace(/[\\/]+$/, '')
  return [trimmedBase, DEFAULT_ORCHESTRATOR_DIR_NAME].join(separator)
}
