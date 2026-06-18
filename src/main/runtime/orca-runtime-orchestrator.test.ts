import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { OrcaRuntimeService } from './orca-runtime'
import { ORCHESTRATOR_FOLDER_REPO_NAME } from '../../shared/automation-orchestrator'
import type { Repo } from '../../shared/types'

const makeFolderRepo = (overrides: Partial<Repo> = {}): Repo => ({
  id: 'orch-repo',
  path: '/tmp/orch',
  displayName: 'orch',
  badgeColor: 'blue',
  addedAt: 1,
  kind: 'folder',
  ...overrides
})

function makeRuntime(): { runtime: OrcaRuntimeService; updateRepo: ReturnType<typeof vi.fn> } {
  const updateRepo = vi.fn((id: string, updates: Partial<Repo>) => ({
    ...makeFolderRepo({ id }),
    ...updates
  }))
  const store = { updateRepo }
  const runtime = new OrcaRuntimeService(store as never)
  return { runtime, updateRepo }
}

describe('OrcaRuntimeService.ensureOrchestratorFolderRepo', () => {
  let dir = ''

  beforeEach(() => {
    dir = join(mkdtempSync(join(tmpdir(), 'orca-orch-runtime-')), 'workdir')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('creates the working directory and provisions a folder repo with the managed name', async () => {
    const { runtime, updateRepo } = makeRuntime()
    const addRepo = vi
      .spyOn(runtime, 'addRepo')
      .mockResolvedValue(makeFolderRepo({ path: dir, displayName: 'workdir' }))

    const repo = await runtime.ensureOrchestratorFolderRepo(dir)

    expect(existsSync(dir)).toBe(true)
    expect(addRepo).toHaveBeenCalledWith(dir, 'folder')
    // Display name differed → reconciled to the managed name.
    expect(updateRepo).toHaveBeenCalledWith('orch-repo', {
      displayName: ORCHESTRATOR_FOLDER_REPO_NAME
    })
    expect(repo.displayName).toBe(ORCHESTRATOR_FOLDER_REPO_NAME)
  })

  it('is idempotent: does not rename a repo already named Orchestrator', async () => {
    const { runtime, updateRepo } = makeRuntime()
    vi.spyOn(runtime, 'addRepo').mockResolvedValue(
      makeFolderRepo({ path: dir, displayName: ORCHESTRATOR_FOLDER_REPO_NAME })
    )

    const repo = await runtime.ensureOrchestratorFolderRepo(dir)

    expect(updateRepo).not.toHaveBeenCalled()
    expect(repo.displayName).toBe(ORCHESTRATOR_FOLDER_REPO_NAME)
  })

  it('dedupes concurrent provisioning for the same dir (no duplicate addRepo)', async () => {
    const { runtime } = makeRuntime()
    const addRepo = vi
      .spyOn(runtime, 'addRepo')
      .mockResolvedValue(makeFolderRepo({ path: dir, displayName: ORCHESTRATOR_FOLDER_REPO_NAME }))

    const [a, b] = await Promise.all([
      runtime.ensureOrchestratorFolderRepo(dir),
      runtime.ensureOrchestratorFolderRepo(dir)
    ])

    expect(addRepo).toHaveBeenCalledTimes(1)
    expect(a).toBe(b)
  })

  it('rejects a relative working directory before touching the filesystem', async () => {
    const { runtime } = makeRuntime()
    const addRepo = vi.spyOn(runtime, 'addRepo')

    await expect(runtime.ensureOrchestratorFolderRepo('relative/dir')).rejects.toThrow(
      /absolute path/
    )
    expect(addRepo).not.toHaveBeenCalled()
  })
})
