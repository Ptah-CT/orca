import type {
  Automation,
  AutomationCreateInput,
  AutomationWebhookDelivery
} from './automations-types'
import type { TuiAgent } from './types'
import { isOrchestratorAutomation } from './automation-orchestrator'

/** Stable name of the auto-seeded orchestrator automation that the GitLab
 *  auto-start poller routes work items to (issue #19). Used both to find an
 *  already-seeded automation and to name a freshly created one, so seeding is
 *  idempotent without a reserved id. */
export const ORCHESTRATOR_AUTOSTART_AUTOMATION_NAME = 'GitLab Auto-Start Orchestrator'

/** Standing instructions for the auto-start orchestrator. The specific work
 *  item is appended per run as a delivery (see buildWorkItemOrchestratorDelivery
 *  + composeAutomationDispatchPrompt), so the prompt itself stays generic. */
const ORCHESTRATOR_AUTOSTART_PROMPT = [
  'You are the Orca orchestrator for unattended GitLab work-item pickup.',
  'A GitLab work item assigned to the auto-start handle has been routed to you as additional context below.',
  'Resolve the correct repository and base branch at runtime, create a dedicated worktree/workspace for that issue,',
  "and link the GitLab issue number so the same issue is never picked up twice. Then work it to completion following the repository's AGENTS.md / CLAUDE.md.",
  'If a workspace is already linked to that issue, do nothing.'
].join('\n')

/** Build the create-input for the auto-start orchestrator automation. Project +
 *  branch stay empty (orchestrator mode resolves real worktrees at runtime); the
 *  schedule is present but disabled so the automation only runs when the poller
 *  triggers it. */
export function buildOrchestratorAutostartAutomationInput(args: {
  agentId: TuiAgent
  timezone: string
  dtstart: number
}): AutomationCreateInput {
  return {
    name: ORCHESTRATOR_AUTOSTART_AUTOMATION_NAME,
    prompt: ORCHESTRATOR_AUTOSTART_PROMPT,
    precheck: null,
    agentId: args.agentId,
    // Orchestrator automations keep the project empty and resolve worktrees at runtime.
    projectId: '',
    workspaceMode: 'orchestrator',
    timezone: args.timezone,
    rrule: 'FREQ=DAILY',
    dtstart: args.dtstart,
    enabled: true,
    // Why: triggered only by the poller — never on a schedule. The rrule is
    // required by the schema but scheduleEnabled:false keeps it from firing.
    scheduleEnabled: false,
    webhook: null
  }
}

/** Resolve a concrete agent for the seeded orchestrator automation. Falls back
 *  to Claude Code when the user's default is unset or the explicit 'blank'. */
export function resolveOrchestratorSeedAgentId(
  defaultTuiAgent: TuiAgent | 'blank' | null | undefined
): TuiAgent {
  return defaultTuiAgent && defaultTuiAgent !== 'blank' ? defaultTuiAgent : 'claude'
}

/** True when an automation is the auto-seeded auto-start orchestrator. */
export function isOrchestratorAutostartAutomation(
  automation: Pick<Automation, 'name' | 'workspaceMode'>
): boolean {
  return (
    isOrchestratorAutomation(automation) &&
    automation.name === ORCHESTRATOR_AUTOSTART_AUTOMATION_NAME
  )
}

/** Find the auto-seeded auto-start orchestrator automation in a list, or null. */
export function findOrchestratorAutostartAutomation<
  T extends Pick<Automation, 'name' | 'workspaceMode'>
>(automations: readonly T[]): T | null {
  return automations.find((automation) => isOrchestratorAutostartAutomation(automation)) ?? null
}

/** Compose the delivery whose body is appended to the orchestrator prompt for a
 *  single routed work item. Carries the repo + issue identity the orchestrator
 *  needs to resolve a worktree at runtime. */
export function buildWorkItemOrchestratorDelivery(args: {
  item: { title: string; url: string; number: number | null }
  repo: { id: string; path: string; displayName?: string | null }
  receivedAt: number
}): AutomationWebhookDelivery {
  const { item, repo } = args
  const repoLabel = repo.displayName?.trim() || repo.path
  const issueLine =
    item.number !== null ? `Issue #${item.number}: ${item.title}` : `Issue: ${item.title}`
  const body = [
    'A GitLab issue assigned to the auto-start handle needs to be picked up.',
    '',
    `Repository: ${repoLabel} (path: ${repo.path}, repoId: ${repo.id})`,
    issueLine,
    `URL: ${item.url}`
  ].join('\n')
  return {
    body,
    contentType: 'text/markdown',
    truncated: false,
    receivedAt: args.receivedAt
  }
}
