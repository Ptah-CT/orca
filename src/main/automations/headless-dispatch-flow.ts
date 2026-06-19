import type { Store } from '../persistence'
import type {
  Automation,
  AutomationDispatchResult,
  AutomationPrecheckResult,
  AutomationRun
} from '../../shared/automations-types'
import {
  didAutomationPrecheckPass,
  formatAutomationPrecheckFailure
} from '../../shared/automation-precheck'
import type { HeadlessAutomationDispatcher } from './headless-dispatch'
import type { AutomationRunTargetResult } from './run-target-resolution'

/** Collaborators the headless dispatch flow needs from AutomationService.
 *  Passed in (rather than reaching into the class) so this launch path lives in
 *  its own focused module. */
export type HeadlessDispatchDeps = {
  store: Store
  headlessDispatcher: HeadlessAutomationDispatcher
  runPrecheck: (automationId: string, runId: string) => Promise<AutomationPrecheckResult | null>
  markDispatchResult: (result: AutomationDispatchResult) => Promise<AutomationRun>
}

/** Launch an automation run without an Orca window: run the precheck (scheduled
 *  runs only), hand off to the headless dispatcher, and wire run-completion back
 *  through markDispatchResult. Returns the persisted run after dispatch. */
export async function runHeadlessAutomationDispatch(
  deps: HeadlessDispatchDeps,
  automation: Automation,
  run: AutomationRun,
  target: Extract<AutomationRunTargetResult, { ok: true }>
): Promise<AutomationRun> {
  const { store } = deps
  const precheckResult =
    run.trigger === 'scheduled' && automation.precheck
      ? await deps.runPrecheck(automation.id, run.id)
      : null
  if (precheckResult && !didAutomationPrecheckPass(precheckResult)) {
    return store.updateAutomationRun({
      runId: run.id,
      status: 'skipped_precheck',
      workspaceId: automation.workspaceId,
      precheckResult,
      error: formatAutomationPrecheckFailure(precheckResult)
    })
  }
  try {
    const launch = await deps.headlessDispatcher({ automation, run, target })
    const updated = store.updateAutomationRun({
      runId: run.id,
      status: 'dispatched',
      workspaceId: launch.workspaceId,
      workspaceDisplayName: launch.workspaceDisplayName ?? null,
      terminalSessionId: launch.terminalSessionId,
      error: null
    })
    if (launch.completion) {
      void launch.completion
        .then((completion) =>
          deps.markDispatchResult({
            runId: run.id,
            status: completion.status,
            workspaceId: launch.workspaceId,
            workspaceDisplayName: launch.workspaceDisplayName ?? null,
            terminalSessionId: launch.terminalSessionId,
            precheckResult,
            outputSnapshot: completion.outputSnapshot ?? null,
            error: completion.error ?? null
          })
        )
        .catch((error) =>
          deps.markDispatchResult({
            runId: run.id,
            status: 'dispatch_failed',
            workspaceId: launch.workspaceId,
            workspaceDisplayName: launch.workspaceDisplayName ?? null,
            terminalSessionId: launch.terminalSessionId,
            error: error instanceof Error ? error.message : String(error)
          })
        )
    }
    return updated
  } catch (error) {
    return store.updateAutomationRun({
      runId: run.id,
      status: 'dispatch_failed',
      workspaceId: automation.workspaceId,
      error: error instanceof Error ? error.message : String(error)
    })
  }
}
