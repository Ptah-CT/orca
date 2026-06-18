import type { AutomationPrecheckResult } from '../../shared/automations-types'

/** Build the precheck result returned when the run target cannot be resolved
 *  (e.g. the SSH connection is gone). The precheck never executed, so timing
 *  and output fields are zeroed and the resolution error is surfaced. */
export function buildPrecheckTargetUnavailableResult(
  command: string,
  error: string
): AutomationPrecheckResult {
  const now = Date.now()
  return {
    command,
    exitCode: null,
    timedOut: false,
    durationMs: 0,
    stdout: '',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    error,
    startedAt: now,
    completedAt: now
  }
}
