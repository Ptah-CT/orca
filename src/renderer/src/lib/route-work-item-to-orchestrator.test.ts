import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const createWorktree = vi.fn()
const getState = vi.fn()
const toastError = vi.fn()

vi.mock('@/store', () => ({
  useAppStore: { getState: () => getState() }
}))
vi.mock('sonner', () => ({ toast: { error: (...args: unknown[]) => toastError(...args) } }))

import { routeWorkItemToOrchestrator } from './route-work-item-to-orchestrator'

const baseRepo = { id: 'repo-1', path: '/code/app', displayName: 'App' }
const item = { title: 'Fix the thing', url: 'http://gl/issues/42', number: 42 }

const ensureOrchestratorAutostart = vi.fn()
const triggerForWorkItem = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  getState.mockReturnValue({
    repos: [baseRepo],
    settings: { defaultTuiAgent: 'claude' },
    createWorktree
  })
  vi.stubGlobal('window', {
    api: { automations: { ensureOrchestratorAutostart, triggerForWorkItem } }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('routeWorkItemToOrchestrator', () => {
  it('ensures the orchestrator automation and triggers it with the work-item delivery', async () => {
    ensureOrchestratorAutostart.mockResolvedValue({ id: 'auto-1' })
    triggerForWorkItem.mockResolvedValue({ status: 'dispatching' })

    const ok = await routeWorkItemToOrchestrator({ item, repoId: 'repo-1' })

    expect(ok).toBe(true)
    expect(ensureOrchestratorAutostart).toHaveBeenCalledTimes(1)
    expect(triggerForWorkItem).toHaveBeenCalledWith({
      id: 'auto-1',
      delivery: expect.objectContaining({ body: expect.stringContaining('Issue #42') })
    })
  })

  it('NEVER creates a worktree directly (issue #19 core requirement)', async () => {
    ensureOrchestratorAutostart.mockResolvedValue({ id: 'auto-1' })
    triggerForWorkItem.mockResolvedValue({ status: 'dispatched' })

    await routeWorkItemToOrchestrator({ item, repoId: 'repo-1' })

    expect(createWorktree).not.toHaveBeenCalled()
  })

  it('returns false when the run is not dispatched (caller retries next tick)', async () => {
    ensureOrchestratorAutostart.mockResolvedValue({ id: 'auto-1' })
    triggerForWorkItem.mockResolvedValue({ status: 'skipped_unavailable' })

    expect(await routeWorkItemToOrchestrator({ item, repoId: 'repo-1' })).toBe(false)
  })

  it('returns false (fail-loud) when routing throws', async () => {
    ensureOrchestratorAutostart.mockRejectedValue(new Error('boom'))

    expect(await routeWorkItemToOrchestrator({ item, repoId: 'repo-1' })).toBe(false)
    expect(toastError).toHaveBeenCalled()
  })

  it('fails loud (toast) and does not route when the repo is unknown', async () => {
    expect(await routeWorkItemToOrchestrator({ item, repoId: 'missing' })).toBe(false)
    expect(ensureOrchestratorAutostart).not.toHaveBeenCalled()
    expect(triggerForWorkItem).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalled()
  })
})
