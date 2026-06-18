import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { resolveAutomationRunTarget } from './run-target-resolution'

const testState = { dir: '' }

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir }
}))

async function createStore() {
  vi.resetModules()
  const { Store, initDataPath } = await import('../persistence')
  initDataPath()
  return new Store()
}

describe('resolveAutomationRunTarget (orchestrator)', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-orchestrator-target-'))
  })

  afterEach(() => {
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('resolves an orchestrator automation to the configured working dir without a repo', async () => {
    const store = await createStore()
    store.updateSettings({ orchestratorWorkingDir: '/srv/orchestrator' })
    const automation = store.createAutomation({
      name: 'Inbound orchestrator',
      prompt: 'Resolve the repo and branch from the webhook context.',
      agentId: 'claude',
      projectId: '',
      workspaceMode: 'orchestrator',
      timezone: 'UTC',
      rrule: 'FREQ=DAILY',
      dtstart: Date.now()
    })

    const target = resolveAutomationRunTarget(store, automation)

    expect(target.ok).toBe(true)
    expect(target).toMatchObject({ ok: true, orchestrator: true, cwd: '/srv/orchestrator' })
    expect('repo' in target).toBe(false)
  })

  it('falls back to a workspaceDir subdir when no orchestrator dir is configured', async () => {
    const store = await createStore()
    store.updateSettings({ workspaceDir: '/home/me/orca/workspaces', orchestratorWorkingDir: null })
    const automation = store.createAutomation({
      name: 'Inbound orchestrator',
      prompt: 'Resolve targets at runtime.',
      agentId: 'claude',
      projectId: '',
      workspaceMode: 'orchestrator',
      timezone: 'UTC',
      rrule: 'FREQ=DAILY',
      dtstart: Date.now()
    })

    const target = resolveAutomationRunTarget(store, automation)

    expect(target).toMatchObject({
      ok: true,
      orchestrator: true,
      cwd: '/home/me/orca/workspaces/.orca-orchestrator'
    })
  })
})
