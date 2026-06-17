import { getRepoIdFromWorktreeId } from '../../shared/worktree-id'
import { registerSessionHandle } from './session-handle-registry'

// Derives the human label a Matrix session handle is named after, and registers
// the speaking handle for a pane key. The label mirrors the desktop
// notification's source (worktree display name, then repo display name) so the
// room prefix reads like the workspace the operator already recognises —
// `[orca matrix-adapter]` instead of `[orca 3ywa]`.

// Minimal slice of the persistence Store this module needs — keeps it decoupled
// from the full Store type and trivially testable. Store satisfies it.
export type SessionLabelStore = {
  getWorktreeMeta(worktreeId: string): { displayName?: string } | undefined
  getRepo(repoId: string): { displayName?: string } | undefined
}

// Resolves the best human label for a session from its worktree, or undefined
// when none is known (no worktree, or only blank display names) so the caller
// falls back to the deterministic slug.
export function resolveSessionLabel(
  store: SessionLabelStore,
  worktreeId: string | undefined
): string | undefined {
  if (!worktreeId) {
    return undefined
  }
  const worktreeName = store.getWorktreeMeta(worktreeId)?.displayName?.trim()
  if (worktreeName) {
    return worktreeName
  }
  const repoName = store.getRepo(getRepoIdFromWorktreeId(worktreeId))?.displayName?.trim()
  return repoName || undefined
}

// Registers (mints-and-persists on first use) the speaking handle for a pane
// key, sourcing the label from the worktree. Idempotent and stable: once a pane
// key has a handle it is returned unchanged. Call early (on every status event)
// so the name is in place before any outbound prefix or inbound @handle lookup.
export function registerSpeakingHandle(
  store: SessionLabelStore,
  paneKey: string,
  worktreeId: string | undefined
): string {
  return registerSessionHandle(paneKey, resolveSessionLabel(store, worktreeId))
}
