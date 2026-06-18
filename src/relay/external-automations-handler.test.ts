import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ExternalAutomationsHandler, buildProviderRunSpec } from './external-automations-handler'
import type { RelayDispatcher } from './dispatcher'

const execFileMock = vi.hoisted(() => {
  const fn = vi.fn((...args: unknown[]) => {
    const callback = args.at(-1)
    if (typeof callback === 'function') {
      const execCallback = callback as (error: Error | null, stdout: string, stderr: string) => void
      execCallback(null, '', '')
    }
  })
  // Why: production code does `const { stdout } = await promisify(execFile)(…)`.
  // Real child_process.execFile defines a custom promisify that resolves to
  // { stdout, stderr }; mirror it here so the mock matches Node, not the
  // single-arg promisify default.
  const promisifyCustom = Symbol.for('nodejs.util.promisify.custom')
  ;(fn as unknown as Record<symbol, unknown>)[promisifyCustom] = (
    file: string,
    args: string[],
    options: unknown
  ): Promise<{ stdout: string; stderr: string }> =>
    new Promise((resolve, reject) => {
      fn(file, args, options, (error: Error | null, stdout: string, stderr: string) => {
        if (error) {
          reject(error)
          return
        }
        resolve({ stdout, stderr })
      })
    })
  return fn
})

vi.mock('child_process', () => ({ execFile: execFileMock }))

type CapturedHandler = (params?: Record<string, unknown>) => Promise<unknown>

function createHandlerHarness(): {
  handler: ExternalAutomationsHandler
  requestHandlers: Map<string, CapturedHandler>
} {
  const requestHandlers = new Map<string, CapturedHandler>()
  const dispatcher = {
    onRequest(method: string, handler: CapturedHandler): void {
      requestHandlers.set(method, handler)
    }
  }
  const handler = new ExternalAutomationsHandler(dispatcher as unknown as RelayDispatcher)
  return { handler, requestHandlers }
}

beforeEach(() => {
  execFileMock.mockClear()
})

describe('ExternalAutomationsHandler', () => {
  it('runs lifecycle actions through a login shell so PATH resolves (issue #14)', async () => {
    const { requestHandlers } = createHandlerHarness()

    await requestHandlers.get('externalAutomations.act')?.({
      provider: 'hermes',
      action: 'run',
      jobId: 'job-1'
    })

    expect(execFileMock).toHaveBeenCalledWith(
      '/bin/sh',
      ['-lc', 'exec "$0" "$@"', 'hermes', 'cron', 'run', 'job-1'],
      expect.objectContaining({ encoding: 'utf-8', timeout: 30_000, env: expect.any(Object) }),
      expect.any(Function)
    )
  })

  it('runs the per-instance CLI path through the login shell (issue #12/#14)', async () => {
    const { requestHandlers } = createHandlerHarness()

    await requestHandlers.get('externalAutomations.act')?.({
      provider: 'hermes',
      action: 'run',
      jobId: 'job-1',
      command: '/opt/hermes/bin/hermes'
    })

    expect(execFileMock).toHaveBeenCalledWith(
      '/bin/sh',
      ['-lc', 'exec "$0" "$@"', '/opt/hermes/bin/hermes', 'cron', 'run', 'job-1'],
      expect.objectContaining({ encoding: 'utf-8', timeout: 30_000, env: expect.any(Object) }),
      expect.any(Function)
    )
  })

  it('detects Hermes via a login shell so brew/nvm/~/.local installs resolve (issue #14)', async () => {
    const { requestHandlers } = createHandlerHarness()
    // First execFile call is the availability probe; report an install that only
    // a login shell's PATH would reveal.
    execFileMock.mockImplementationOnce((...args: unknown[]) => {
      const callback = args.at(-1) as (error: Error | null, stdout: string, stderr: string) => void
      callback(null, '/home/user/.local/bin/hermes\n', '')
    })

    const result = (await requestHandlers.get('externalAutomations.list')?.({
      provider: 'hermes'
    })) as { hermesAvailable: boolean }

    expect(execFileMock).toHaveBeenCalledWith(
      '/bin/sh',
      ['-lc', 'command -v "$1"', 'sh', 'hermes'],
      expect.objectContaining({ encoding: 'utf-8', timeout: 5000, env: expect.any(Object) }),
      expect.any(Function)
    )
    expect(result.hermesAvailable).toBe(true)
  })

  it('reports Hermes unavailable when the login-shell probe finds nothing (issue #14)', async () => {
    const { requestHandlers } = createHandlerHarness()

    const result = (await requestHandlers.get('externalAutomations.list')?.({
      provider: 'hermes'
    })) as { hermesAvailable: boolean }

    expect(result.hermesAvailable).toBe(false)
  })

  it('propagates command failures so the host surfaces them (issue #14)', async () => {
    const { requestHandlers } = createHandlerHarness()
    execFileMock.mockImplementationOnce((...args: unknown[]) => {
      const callback = args.at(-1) as (error: Error | null, stdout: string, stderr: string) => void
      callback(new Error('hermes: command not found'), '', '')
    })

    await expect(
      requestHandlers.get('externalAutomations.act')?.({
        provider: 'hermes',
        action: 'run',
        jobId: 'job-1'
      })
    ).rejects.toThrow('hermes: command not found')
  })

  it('paginates remote Hermes run history after ref lookup', async () => {
    const { handler, requestHandlers } = createHandlerHarness()
    const handlerInternals = handler as unknown as {
      readHermesRunRefs: (jobId: string) => Promise<{ id: string; run_at: string }[]>
      hydrateHermesRunRef: (
        jobId: string,
        ref: { id: string; run_at: string }
      ) => Promise<{ id: string; run_at: string }>
    }
    handlerInternals.readHermesRunRefs = vi.fn().mockResolvedValue([
      {
        id: 'cron_job-1_20260516_090000',
        run_at: '2026-05-16T09:00:00'
      },
      {
        id: 'job-1:2026-05-15_09-00-00.md',
        run_at: '2026-05-15T09:00:00'
      },
      {
        id: 'job-1:2026-05-14_09-00-00.md',
        run_at: '2026-05-14T09:00:00'
      }
    ])
    handlerInternals.hydrateHermesRunRef = vi.fn(async (_jobId, ref) => ref)

    const result = (await requestHandlers.get('externalAutomations.runs')?.({
      provider: 'hermes',
      jobId: 'job-1',
      page: 1,
      pageSize: 2
    })) as { total: number; runs: { id: string }[] }

    expect(result.total).toBe(3)
    expect(result.runs.map((run) => run.id)).toEqual([
      'cron_job-1_20260516_090000',
      'job-1:2026-05-15_09-00-00.md'
    ])
  })

  it('uses a count-only path for remote Hermes manager listing run counts', async () => {
    const { handler, requestHandlers } = createHandlerHarness()
    const handlerInternals = handler as unknown as {
      readHermesRunCount: (jobId: string) => Promise<number>
    }
    handlerInternals.readHermesRunCount = vi.fn().mockResolvedValue(42)

    const result = (await requestHandlers.get('externalAutomations.runs')?.({
      provider: 'hermes',
      jobId: 'job-1',
      page: 1,
      pageSize: 0
    })) as { total: number; runs: unknown[] }

    expect(result).toEqual({ total: 42, runs: [] })
  })

  it('deduplicates concurrent remote Hermes count reads', async () => {
    const { handler, requestHandlers } = createHandlerHarness()
    let resolveRefs: (refs: { id: string; run_at: string }[]) => void = () => {}
    const readHermesRunRefs = vi.fn(
      () =>
        new Promise<{ id: string; run_at: string }[]>((resolve) => {
          resolveRefs = resolve
        })
    )
    const handlerInternals = handler as unknown as {
      readHermesRunRefs: typeof readHermesRunRefs
    }
    handlerInternals.readHermesRunRefs = readHermesRunRefs

    const first = requestHandlers.get('externalAutomations.runs')?.({
      provider: 'hermes',
      jobId: 'job-1',
      page: 1,
      pageSize: 0
    })
    const second = requestHandlers.get('externalAutomations.runs')?.({
      provider: 'hermes',
      jobId: 'job-1',
      page: 1,
      pageSize: 0
    })

    expect(readHermesRunRefs).toHaveBeenCalledTimes(1)
    resolveRefs([
      { id: 'job-1:2026-05-15_09-00-00.md', run_at: '2026-05-15T09:00:00' },
      { id: 'job-1:2026-05-16_09-00-00.md', run_at: '2026-05-16T09:00:00' }
    ])

    await expect(Promise.all([first, second])).resolves.toEqual([
      { total: 2, runs: [] },
      { total: 2, runs: [] }
    ])
  })

  it('clears the remote Hermes count cache after lifecycle actions', async () => {
    const { handler, requestHandlers } = createHandlerHarness()
    const readHermesRunRefs = vi
      .fn()
      .mockResolvedValueOnce([
        { id: 'job-1:2026-05-15_09-00-00.md', run_at: '2026-05-15T09:00:00' }
      ])
      .mockResolvedValueOnce([
        { id: 'job-1:2026-05-15_09-00-00.md', run_at: '2026-05-15T09:00:00' },
        { id: 'job-1:2026-05-16_09-00-00.md', run_at: '2026-05-16T09:00:00' }
      ])
    const handlerInternals = handler as unknown as {
      readHermesRunRefs: typeof readHermesRunRefs
    }
    handlerInternals.readHermesRunRefs = readHermesRunRefs

    await expect(
      requestHandlers.get('externalAutomations.runs')?.({
        provider: 'hermes',
        jobId: 'job-1',
        page: 1,
        pageSize: 0
      })
    ).resolves.toEqual({ total: 1, runs: [] })
    await expect(
      requestHandlers.get('externalAutomations.runs')?.({
        provider: 'hermes',
        jobId: 'job-1',
        page: 1,
        pageSize: 0
      })
    ).resolves.toEqual({ total: 1, runs: [] })

    await requestHandlers.get('externalAutomations.act')?.({
      provider: 'hermes',
      action: 'run',
      jobId: 'job-1'
    })
    await expect(
      requestHandlers.get('externalAutomations.runs')?.({
        provider: 'hermes',
        jobId: 'job-1',
        page: 1,
        pageSize: 0
      })
    ).resolves.toEqual({ total: 2, runs: [] })
    expect(readHermesRunRefs).toHaveBeenCalledTimes(2)
  })

  it('evicts oldest remote Hermes count cache entries when many job ids are observed', async () => {
    const { handler, requestHandlers } = createHandlerHarness()
    const readHermesRunRefs = vi.fn(async (jobId: string) =>
      jobId === 'job-0'
        ? [{ id: 'job-0:2026-05-15_09-00-00.md', run_at: '2026-05-15T09:00:00' }]
        : []
    )
    const handlerInternals = handler as unknown as {
      readHermesRunRefs: typeof readHermesRunRefs
    }
    handlerInternals.readHermesRunRefs = readHermesRunRefs

    await expect(
      requestHandlers.get('externalAutomations.runs')?.({
        provider: 'hermes',
        jobId: 'job-0',
        page: 1,
        pageSize: 0
      })
    ).resolves.toEqual({ total: 1, runs: [] })

    for (let i = 1; i <= 200; i += 1) {
      await requestHandlers.get('externalAutomations.runs')?.({
        provider: 'hermes',
        jobId: `job-${i}`,
        page: 1,
        pageSize: 0
      })
    }

    await expect(
      requestHandlers.get('externalAutomations.runs')?.({
        provider: 'hermes',
        jobId: 'job-0',
        page: 1,
        pageSize: 0
      })
    ).resolves.toEqual({ total: 1, runs: [] })

    expect(readHermesRunRefs).toHaveBeenCalledTimes(202)
  })
})

describe('buildProviderRunSpec', () => {
  it('wraps the command in a login shell on POSIX so PATH resolves (issue #14)', () => {
    expect(buildProviderRunSpec('hermes', ['cron', 'run', 'job-1'], 'linux')).toEqual({
      file: '/bin/sh',
      args: ['-lc', 'exec "$0" "$@"', 'hermes', 'cron', 'run', 'job-1'],
      windowsHide: false
    })
  })

  it('passes a per-instance path as a positional param, never interpolated (issue #14)', () => {
    // Free-text args reach the shell only as positional params, so they cannot
    // inject — the script is the fixed literal `exec "$0" "$@"`.
    expect(
      buildProviderRunSpec(
        '/opt/hermes/bin/hermes',
        ['cron', 'create', '5m', 'a; rm -rf ~'],
        'linux'
      )
    ).toEqual({
      file: '/bin/sh',
      args: [
        '-lc',
        'exec "$0" "$@"',
        '/opt/hermes/bin/hermes',
        'cron',
        'create',
        '5m',
        'a; rm -rf ~'
      ],
      windowsHide: false
    })
  })

  it('runs the binary directly without a shell on Windows (issue #14)', () => {
    // No /bin/sh on Windows OpenSSH hosts, and no `shell: true` so Node quotes
    // the free-text args itself instead of leaving them for cmd.exe to reparse.
    expect(
      buildProviderRunSpec('C:\\hermes\\hermes.exe', ['cron', 'run', 'job-1'], 'win32')
    ).toEqual({
      file: 'C:\\hermes\\hermes.exe',
      args: ['cron', 'run', 'job-1'],
      windowsHide: true
    })
  })
})
