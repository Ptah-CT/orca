/* eslint-disable max-lines -- Why: external automation mapping and lifecycle IPC share fixtures. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createExternalAutomation,
  listExternalAutomationManagers,
  listExternalAutomationRuns,
  runExternalAutomationAction,
  updateExternalAutomation
} from './external-manager'
import { mapHermesJobs, mapOpenClawJobs } from './external-job-mappers'
import { getActiveMultiplexer } from '../ipc/ssh'
import type { Store } from '../persistence'
import type * as Fs from 'fs'

const execFileMock = vi.hoisted(() =>
  vi.fn((...args: unknown[]) => {
    const callback = args.at(-1)
    if (typeof callback === 'function') {
      const execCallback = callback as (error: Error | null, stdout: string, stderr: string) => void
      execCallback(null, '', '')
    }
    return { kill: vi.fn() }
  })
)
const existsSyncMock = vi.hoisted(() => vi.fn(() => false))

function resolveExecFileMock(...args: unknown[]) {
  const callback = args.at(-1)
  if (typeof callback === 'function') {
    const execCallback = callback as (error: Error | null, stdout: string, stderr: string) => void
    execCallback(null, '', '')
  }
  return { kill: vi.fn() }
}

vi.mock('child_process', () => ({ execFile: execFileMock }))
vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof Fs>('fs')
  return {
    ...actual,
    existsSync: existsSyncMock
  }
})

vi.mock('../ipc/ssh', () => ({
  getActiveMultiplexer: vi.fn()
}))

function storeWithInstances(instances: unknown[] = []): Store {
  return { getSettings: () => ({ hermesInstances: instances }) } as unknown as Store
}
const STORE = storeWithInstances()

beforeEach(() => {
  execFileMock.mockReset()
  execFileMock.mockImplementation(resolveExecFileMock)
  existsSyncMock.mockReturnValue(false)
  vi.mocked(getActiveMultiplexer).mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('listExternalAutomationManagers', () => {
  it('settles when a local command lookup hangs', async () => {
    vi.useFakeTimers()
    execFileMock.mockImplementation(() => ({ kill: vi.fn() }))
    const promise = listExternalAutomationManagers({
      getSshTargets: () => []
    } as unknown as Store)
    let settled = false
    void promise.finally(() => {
      settled = true
    })

    await vi.advanceTimersByTimeAsync(5_000)
    await Promise.resolve()

    expect(settled).toBe(true)
    await expect(promise).resolves.toEqual([])
  })

  it('surfaces a dedicated manager per configured local Hermes instance', async () => {
    const managers = await listExternalAutomationManagers({
      getSshTargets: () => [],
      getSettings: () => ({
        hermesInstances: [
          { id: 'personal', name: 'Personal', home: '' },
          // Skipped: blank name (half-filled draft).
          { id: 'draft', name: '   ', home: '/x' }
        ]
      })
    } as unknown as Store)

    const instanceManager = managers.find((manager) => manager.id === 'hermes:instance:personal')
    expect(instanceManager).toMatchObject({
      id: 'hermes:instance:personal',
      provider: 'hermes',
      label: 'Hermes — Personal',
      target: { type: 'local' }
    })
    expect(managers.some((manager) => manager.id === 'hermes:instance:draft')).toBe(false)
  })

  it('makes a local instance pinned to a non-active home read-only', async () => {
    // Why (issue #9): local mutations always hit the active home, so a manager
    // for a different home must not advertise canManage and would otherwise write
    // the active home's job list.
    const managers = await listExternalAutomationManagers({
      getSshTargets: () => [],
      getSettings: () => ({
        hermesInstances: [
          { id: 'staging', name: 'Staging', home: '/tmp/not-the-active-hermes-home' }
        ]
      })
    } as unknown as Store)

    const instanceManager = managers.find((manager) => manager.id === 'hermes:instance:staging')
    expect(instanceManager).toMatchObject({
      id: 'hermes:instance:staging',
      target: { type: 'local' },
      canManage: false
    })
    expect(instanceManager?.error).toMatch(/read-only/i)
  })

  it('routes an instance bound to a connected SSH target through its relay', async () => {
    // Why: covers the happy-path wiring (connectionId → matching target →
    // listRemoteManager) that the missing-connection test does not exercise.
    const request = vi.fn().mockResolvedValue({ jobs: [], hermesAvailable: true })
    vi.mocked(getActiveMultiplexer).mockReturnValue({
      isDisposed: () => false,
      request
    } as unknown as ReturnType<typeof getActiveMultiplexer>)

    const managers = await listExternalAutomationManagers({
      getSshTargets: () => [{ id: 'devbox', label: 'Dev box', host: 'h', port: 22, username: 'u' }],
      getSettings: () => ({
        hermesInstances: [{ id: 'work', name: 'Work bot', home: '', connectionId: 'devbox' }]
      })
    } as unknown as Store)

    expect(managers.find((manager) => manager.id === 'hermes:instance:work')).toMatchObject({
      id: 'hermes:instance:work',
      provider: 'hermes',
      label: 'Hermes — Work bot',
      target: { type: 'ssh', connectionId: 'devbox' },
      status: 'available',
      canManage: true
    })
    expect(request).toHaveBeenCalledWith('externalAutomations.list', { provider: 'hermes' })
  })

  it('forwards a per-instance CLI path to the remote relay (issue #12)', async () => {
    // Why: the relay runs `hermes` bare off the remote PATH; an instance wrapper
    // that is not on PATH must be passed through so it can be found.
    const request = vi.fn().mockResolvedValue({ jobs: [], hermesAvailable: true })
    vi.mocked(getActiveMultiplexer).mockReturnValue({
      isDisposed: () => false,
      request
    } as unknown as ReturnType<typeof getActiveMultiplexer>)

    await listExternalAutomationManagers({
      getSshTargets: () => [{ id: 'devbox', label: 'Dev box', host: 'h', port: 22, username: 'u' }],
      getSettings: () => ({
        hermesInstances: [
          {
            id: 'work',
            name: 'Work bot',
            home: '',
            cliPath: '/opt/hermes/bin/hermes',
            connectionId: 'devbox'
          }
        ]
      })
    } as unknown as Store)

    expect(request).toHaveBeenCalledWith('externalAutomations.list', {
      provider: 'hermes',
      command: '/opt/hermes/bin/hermes'
    })
  })

  it('marks an instance bound to a missing SSH connection as unavailable', async () => {
    const managers = await listExternalAutomationManagers({
      getSshTargets: () => [],
      getSettings: () => ({
        hermesInstances: [{ id: 'work', name: 'Work bot', home: '', connectionId: 'devbox' }]
      })
    } as unknown as Store)

    expect(managers.find((manager) => manager.id === 'hermes:instance:work')).toMatchObject({
      id: 'hermes:instance:work',
      status: 'unavailable',
      canManage: false,
      target: { type: 'ssh', connectionId: 'devbox' }
    })
  })

  it('suppresses the generic remote Hermes manager when an instance covers that target (issue #14)', async () => {
    const request = vi.fn().mockResolvedValue({ jobs: [], hermesAvailable: true })
    vi.mocked(getActiveMultiplexer).mockReturnValue({
      isDisposed: () => false,
      request
    } as unknown as ReturnType<typeof getActiveMultiplexer>)

    const managers = await listExternalAutomationManagers({
      getSshTargets: () => [{ id: 'devbox', label: 'Dev box', host: 'h', port: 22, username: 'u' }],
      getSettings: () => ({
        hermesInstances: [{ id: 'work', name: 'Work bot', home: '', connectionId: 'devbox' }]
      })
    } as unknown as Store)

    // The named per-instance source remains; the generic `hermes:ssh:devbox`
    // duplicate that probes bare `hermes` is gone. OpenClaw still shows.
    expect(managers.some((manager) => manager.id === 'hermes:instance:work')).toBe(true)
    expect(managers.some((manager) => manager.id === 'hermes:ssh:devbox')).toBe(false)
    expect(managers.some((manager) => manager.id === 'openclaw:ssh:devbox')).toBe(true)
  })

  it('keeps the generic remote Hermes manager for targets without an instance (issue #14)', async () => {
    const request = vi.fn().mockResolvedValue({ jobs: [], hermesAvailable: true })
    vi.mocked(getActiveMultiplexer).mockReturnValue({
      isDisposed: () => false,
      request
    } as unknown as ReturnType<typeof getActiveMultiplexer>)

    const managers = await listExternalAutomationManagers({
      getSshTargets: () => [
        { id: 'devbox', label: 'Dev box', host: 'h', port: 22, username: 'u' },
        { id: 'other', label: 'Other', host: 'h2', port: 22, username: 'u' }
      ],
      getSettings: () => ({
        hermesInstances: [{ id: 'work', name: 'Work bot', home: '', connectionId: 'devbox' }]
      })
    } as unknown as Store)

    expect(managers.some((manager) => manager.id === 'hermes:ssh:devbox')).toBe(false)
    expect(managers.some((manager) => manager.id === 'hermes:ssh:other')).toBe(true)
  })

  it('suppresses the generic local Hermes manager when a local instance exists (issue #14)', async () => {
    // The default execFile mock resolves `which hermes`, so the generic local
    // manager would otherwise surface alongside the per-instance one.
    const managers = await listExternalAutomationManagers({
      getSshTargets: () => [],
      getSettings: () => ({
        hermesInstances: [{ id: 'personal', name: 'Personal', home: '' }]
      })
    } as unknown as Store)

    expect(managers.some((manager) => manager.id === 'hermes:instance:personal')).toBe(true)
    expect(managers.some((manager) => manager.id === 'hermes:local')).toBe(false)
  })

  it('keeps the generic local Hermes manager when no local instance exists (issue #14)', async () => {
    const managers = await listExternalAutomationManagers({
      getSshTargets: () => [],
      getSettings: () => ({ hermesInstances: [] })
    } as unknown as Store)

    expect(managers.some((manager) => manager.id === 'hermes:local')).toBe(true)
  })
})

describe('mapHermesJobs', () => {
  it('normalizes Hermes cron jobs into external automation rows', () => {
    const jobs = mapHermesJobs('hermes:local', [
      {
        id: 'job-1',
        name: 'Nightly audit',
        prompt: 'Audit the repo for risky dependency changes',
        schedule_display: '0 9 * * 1-5',
        enabled: true,
        state: 'scheduled',
        next_run_at: '2026-05-16T09:00:00Z',
        last_run_at: '2026-05-15T09:00:00Z',
        last_status: 'ok',
        workdir: '/repo'
      }
    ])

    expect(jobs).toEqual([
      {
        id: 'job-1',
        managerId: 'hermes:local',
        provider: 'hermes',
        name: 'Nightly audit',
        schedule: '0 9 * * 1-5',
        rawSchedule: '0 9 * * 1-5',
        enabled: true,
        state: 'scheduled',
        prompt: 'Audit the repo for risky dependency changes',
        promptPreview: 'Audit the repo for risky dependency changes',
        nextRunAt: '2026-05-16T09:00:00Z',
        lastRunAt: '2026-05-15T09:00:00Z',
        lastStatus: 'ok',
        lastError: null,
        workdir: '/repo',
        runCount: 0,
        runs: []
      }
    ])
  })

  it('normalizes Hermes output files into run history', () => {
    const jobs = mapHermesJobs('hermes:local', [
      {
        id: 'job-1',
        name: 'Nightly audit',
        schedule_display: '0 9 * * 1-5',
        runs: [
          {
            id: 'job-1:2026-05-15_09-00-00.md',
            job_id: 'job-1',
            run_at: '2026-05-15T09:00:00',
            status: 'completed',
            output_preview: 'No risky dependency changes.',
            output_path: '/home/me/.hermes/cron/output/job-1/2026-05-15_09-00-00.md'
          },
          {
            id: 'job-1:2026-05-14_09-00-00.md',
            job_id: 'job-1',
            run_at: '2026-05-14T09:00:00',
            status: 'failed',
            error: 'RuntimeError: missing key'
          }
        ]
      }
    ])

    expect(jobs[0].runs).toEqual([
      {
        id: 'job-1:2026-05-15_09-00-00.md',
        managerId: 'hermes:local',
        provider: 'hermes',
        jobId: 'job-1',
        runAt: '2026-05-15T09:00:00',
        status: 'completed',
        outputPreview: 'No risky dependency changes.',
        outputContent: null,
        error: null,
        outputPath: '/home/me/.hermes/cron/output/job-1/2026-05-15_09-00-00.md'
      },
      {
        id: 'job-1:2026-05-14_09-00-00.md',
        managerId: 'hermes:local',
        provider: 'hermes',
        jobId: 'job-1',
        runAt: '2026-05-14T09:00:00',
        status: 'failed',
        outputPreview: null,
        outputContent: null,
        error: 'RuntimeError: missing key',
        outputPath: null
      }
    ])
  })

  it('falls back to script and schedule fields for older Hermes records', () => {
    const jobs = mapHermesJobs('hermes:local', [
      {
        id: 'job-2',
        script: 'disk-check.sh',
        no_agent: true,
        schedule: { display: 'every 30m' },
        enabled: false,
        state: 'paused',
        last_delivery_error: 'home channel missing'
      }
    ])

    expect(jobs[0]).toMatchObject({
      id: 'job-2',
      name: 'Script: disk-check.sh',
      schedule: 'every 30m',
      enabled: false,
      state: 'paused',
      promptPreview: 'Script: disk-check.sh',
      prompt: null,
      rawSchedule: 'every 30m',
      lastError: 'home channel missing'
    })
  })
})

describe('createExternalAutomation', () => {
  it('creates local Hermes cron jobs through the CLI', async () => {
    await createExternalAutomation(
      {
        managerId: 'hermes:local',
        provider: 'hermes',
        target: { type: 'local' },
        name: 'Nightly audit',
        prompt: 'Audit the repo',
        schedule: '0 9 * * 1-5',
        workdir: '/repo'
      },
      STORE
    )

    expect(execFileMock).toHaveBeenCalledWith(
      'hermes',
      [
        'cron',
        'create',
        '0 9 * * 1-5',
        'Audit the repo',
        '--name',
        'Nightly audit',
        '--deliver',
        'local',
        '--workdir',
        '/repo'
      ],
      { encoding: 'utf-8', timeout: 30_000 },
      expect.any(Function)
    )
  })

  it('runs a per-instance local wrapper instead of bare hermes (issue #12)', async () => {
    await createExternalAutomation(
      {
        managerId: 'hermes:instance:personal',
        provider: 'hermes',
        target: { type: 'local' },
        name: 'Nightly audit',
        prompt: 'Audit the repo',
        schedule: '0 9 * * 1-5',
        workdir: null
      },
      storeWithInstances([{ id: 'personal', name: 'Personal', home: '', cliPath: '/opt/hermes' }])
    )

    expect(execFileMock).toHaveBeenCalledWith(
      '/opt/hermes',
      expect.arrayContaining(['cron', 'create']),
      { encoding: 'utf-8', timeout: 30_000 },
      expect.any(Function)
    )
  })

  it('settles when local Hermes cron creation hangs', async () => {
    vi.useFakeTimers()
    const killMock = vi.fn()
    execFileMock.mockImplementation(() => ({ kill: killMock }))

    const promise = createExternalAutomation(
      {
        managerId: 'hermes:local',
        provider: 'hermes',
        target: { type: 'local' },
        name: 'Nightly audit',
        prompt: 'Audit the repo',
        schedule: '0 9 * * 1-5',
        workdir: null
      },
      STORE
    )
    let settled = false
    void promise
      .catch(() => undefined)
      .finally(() => {
        settled = true
      })

    await vi.advanceTimersByTimeAsync(30_000)
    await Promise.resolve()

    expect(settled).toBe(true)
    await expect(promise).rejects.toThrow('Local automation command timed out')
    expect(killMock).toHaveBeenCalled()
  })

  it('updates local Hermes cron jobs through the CLI', async () => {
    await updateExternalAutomation(
      {
        managerId: 'hermes:local',
        provider: 'hermes',
        target: { type: 'local' },
        jobId: 'job-1',
        name: 'Nightly audit',
        prompt: 'Audit the repo',
        schedule: '0 10 * * 1-5',
        workdir: '/repo'
      },
      STORE
    )

    expect(execFileMock).toHaveBeenCalledWith(
      'hermes',
      [
        'cron',
        'edit',
        'job-1',
        '--schedule',
        '0 10 * * 1-5',
        '--prompt',
        'Audit the repo',
        '--name',
        'Nightly audit',
        '--workdir',
        '/repo'
      ],
      { encoding: 'utf-8', timeout: 30_000 },
      expect.any(Function)
    )
  })
})

describe('runExternalAutomationAction', () => {
  it('runs local Hermes lifecycle actions through the CLI', async () => {
    await runExternalAutomationAction(
      {
        managerId: 'hermes:local',
        provider: 'hermes',
        target: { type: 'local' },
        jobId: 'job-1',
        action: 'run'
      },
      STORE
    )

    expect(execFileMock).toHaveBeenCalledWith(
      'hermes',
      ['cron', 'run', 'job-1'],
      { encoding: 'utf-8', timeout: 30_000 },
      expect.any(Function)
    )
  })

  it('rejects job IDs that could be parsed as CLI options', async () => {
    await expect(
      runExternalAutomationAction(
        {
          managerId: 'hermes:local',
          provider: 'hermes',
          target: { type: 'local' },
          jobId: '-help',
          action: 'run'
        },
        STORE
      )
    ).rejects.toThrow('Invalid external automation job ID.')

    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('maps OpenClaw lifecycle actions through its cron CLI names', async () => {
    await runExternalAutomationAction(
      {
        managerId: 'openclaw:local',
        provider: 'openclaw',
        target: { type: 'local' },
        jobId: 'job-1',
        action: 'pause'
      },
      STORE
    )

    expect(execFileMock).toHaveBeenCalledWith(
      'openclaw',
      ['cron', 'disable', 'job-1'],
      { encoding: 'utf-8', timeout: 30_000 },
      expect.any(Function)
    )
  })
})

describe('listExternalAutomationRuns', () => {
  it('requests paginated Hermes runs from the remote relay', async () => {
    const request = vi.fn().mockResolvedValue({
      total: 42,
      runs: [
        {
          id: 'job-1:2026-05-15_09-00-00.md',
          job_id: 'job-1',
          run_at: '2026-05-15T09:00:00',
          status: 'completed',
          output_preview: 'No risky dependency changes.'
        }
      ]
    })
    vi.mocked(getActiveMultiplexer).mockReturnValue({
      isDisposed: () => false,
      request
    } as unknown as ReturnType<typeof getActiveMultiplexer>)

    await expect(
      listExternalAutomationRuns({
        managerId: 'hermes:ssh:ssh-1',
        provider: 'hermes',
        target: { type: 'ssh', connectionId: 'ssh-1' },
        jobId: 'job-1',
        page: 2,
        pageSize: 10
      })
    ).resolves.toMatchObject({
      managerId: 'hermes:ssh:ssh-1',
      provider: 'hermes',
      jobId: 'job-1',
      page: 2,
      pageSize: 10,
      total: 42,
      runs: [
        {
          id: 'job-1:2026-05-15_09-00-00.md',
          managerId: 'hermes:ssh:ssh-1',
          provider: 'hermes',
          jobId: 'job-1',
          runAt: '2026-05-15T09:00:00',
          status: 'completed',
          outputPreview: 'No risky dependency changes.'
        }
      ]
    })

    expect(request).toHaveBeenCalledWith('externalAutomations.runs', {
      provider: 'hermes',
      jobId: 'job-1',
      page: 2,
      pageSize: 10
    })
  })
})

describe('mapOpenClawJobs', () => {
  it('normalizes OpenClaw cron jobs into external automation rows', () => {
    const jobs = mapOpenClawJobs('openclaw:local', {
      version: 1,
      jobs: [
        {
          id: 'claw-1',
          name: 'Morning report',
          enabled: true,
          schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'America/Phoenix' },
          payload: { kind: 'agentTurn', message: 'Summarize overnight alerts' },
          state: {
            nextRunAtMs: Date.parse('2026-05-16T16:00:00Z'),
            lastRunAtMs: Date.parse('2026-05-15T16:00:00Z'),
            lastRunStatus: 'ok'
          }
        }
      ]
    })

    expect(jobs[0]).toMatchObject({
      id: 'claw-1',
      managerId: 'openclaw:local',
      provider: 'openclaw',
      name: 'Morning report',
      schedule: 'cron 0 9 * * * @ America/Phoenix',
      rawSchedule: '0 9 * * *',
      enabled: true,
      state: 'ok',
      prompt: 'Summarize overnight alerts',
      promptPreview: 'Summarize overnight alerts',
      nextRunAt: '2026-05-16T16:00:00.000Z',
      lastRunAt: '2026-05-15T16:00:00.000Z',
      lastStatus: 'ok'
    })
  })
})
