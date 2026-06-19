import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { buildWorkItemOrchestratorDelivery } from '../../../shared/orchestrator-autostart'
import { translate } from '@/i18n/i18n'

// Why (issue #19): the GitLab auto-start poller must NOT create worktrees
// directly. It routes each picked-up work item to an orchestrator automation
// (workspaceMode:'orchestrator'), which resolves repo + branch at runtime and
// owns worktree creation. This module is the transport from poller to that
// orchestrator — the brain in front of Orca.

/**
 * Route a GitLab work item to the auto-start orchestrator automation, seeding
 * that automation on first use (idempotent). Returns true when the run was
 * dispatched, false otherwise (so the caller can free its dedup slot and retry).
 */
export async function routeWorkItemToOrchestrator(args: {
  item: { title: string; url: string; number: number | null }
  repoId: string
}): Promise<boolean> {
  const store = useAppStore.getState()
  const repo = store.repos.find((entry) => entry.id === args.repoId)
  if (!repo) {
    // Fail-loud: a missing repo means a store inconsistency, not a no-op.
    console.error(`[gitlab-autostart] repo not found for orchestrator routing: ${args.repoId}`)
    toast.error(
      translate(
        'auto.lib.routeWorkItemToOrchestrator.repoUnavailable',
        'Auto-start: repository for the routed issue is no longer available.'
      )
    )
    return false
  }
  try {
    // Find-or-create runs in main in one turn — no check-then-act race here.
    const target = await window.api.automations.ensureOrchestratorAutostart()
    const delivery = buildWorkItemOrchestratorDelivery({
      item: args.item,
      repo: { id: repo.id, path: repo.path, displayName: repo.displayName },
      receivedAt: Date.now()
    })
    const run = await window.api.automations.triggerForWorkItem({ id: target.id, delivery })
    return run.status === 'dispatching' || run.status === 'dispatched'
  } catch (error) {
    // Fail-loud: a routing failure must be visible, not silently swallowed.
    const reason = error instanceof Error ? error.message : String(error)
    console.error('[gitlab-autostart] orchestrator routing failed:', reason)
    toast.error(
      translate(
        'auto.lib.routeWorkItemToOrchestrator.routingFailed',
        'Auto-start: routing to orchestrator failed — {{reason}}',
        { reason }
      )
    )
    return false
  }
}
