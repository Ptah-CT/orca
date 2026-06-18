/* eslint-disable max-lines -- Why: external automation discovery, pagination,
 * and lifecycle routing share provider/target validation and remote relay fallbacks. */
import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { readFile } from 'fs/promises'
import { homedir } from 'os'
import { join } from 'path'
import type {
  ExternalAutomationAction,
  ExternalAutomationActionInput,
  ExternalAutomationCreateInput,
  ExternalAutomationManager,
  ExternalAutomationProvider,
  ExternalAutomationRunsInput,
  ExternalAutomationRunsPage,
  ExternalAutomationUpdateInput
} from '../../shared/automations-types'
import type { SshTarget } from '../../shared/ssh-types'
import type { HermesInstance } from '../../shared/types'
import {
  normalizeHermesInstanceConnectionId,
  resolveHermesInstanceCommand
} from '../../shared/hermes-instance-agent'
import type { Store } from '../persistence'
import { getActiveMultiplexer } from '../ipc/ssh'
import { getActiveHermesHome } from '../hermes/active-home'
import { mapHermesJobs, mapOpenClawJobs } from './external-job-mappers'
import {
  clearHermesCronOutputRunCountCache,
  readHermesCronOutputRunsPage
} from './hermes-cron-output'

// Why: resolve at call time so the active Hermes instance (settings) retargets
// job discovery without re-importing this module.
function getHermesJobsFile(home: string = getActiveHermesHome()): string {
  return join(home, 'cron', 'jobs.json')
}
const OPENCLAW_JOBS_FILE = join(homedir(), '.openclaw', 'cron', 'jobs.json')
const EXTERNAL_JOB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/
// Why (issue #9/#12): per-instance manager ids carry the instance id so the
// command resolver can recover the instance's custom CLI path from a mutation.
const HERMES_INSTANCE_MANAGER_ID_PREFIX = 'hermes:instance:'

/** Resolve the custom Hermes CLI path for a per-instance manager id (issue #12),
 *  or null for the generic local/per-target managers and openclaw managers. */
function resolveManagerHermesCliPath(store: Store, managerId: string): string | null {
  if (!managerId.startsWith(HERMES_INSTANCE_MANAGER_ID_PREFIX)) {
    return null
  }
  const instanceId = managerId.slice(HERMES_INSTANCE_MANAGER_ID_PREFIX.length)
  const instance = (store.getSettings?.()?.hermesInstances ?? []).find(
    (candidate) => candidate.id === instanceId
  )
  return resolveHermesInstanceCommand(instance)
}
const LOCAL_COMMAND_LOOKUP_TIMEOUT_MS = 5_000
const LOCAL_AUTOMATION_COMMAND_TIMEOUT_MS = 30_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function isCommandOnPath(command: string): Promise<boolean> {
  const finder = process.platform === 'win32' ? 'where' : 'which'
  try {
    await runLocalCommandLookup(finder, [command])
    return true
  } catch {
    return false
  }
}

function runLocalCommandLookup(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof execFile> | null = null
    let settled = false

    const finish = (error: Error | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      if (error) {
        reject(error)
        return
      }
      resolve()
    }

    // Why: these probes run while loading Automations; a wedged PATH shim must
    // not keep the list IPC pending forever.
    const timeout = setTimeout(() => {
      child?.kill()
      finish(new Error(`Command lookup timed out after ${LOCAL_COMMAND_LOOKUP_TIMEOUT_MS}ms.`))
    }, LOCAL_COMMAND_LOOKUP_TIMEOUT_MS)

    try {
      child = execFile(command, args, { encoding: 'utf-8' }, (error) => {
        finish(error ?? null)
      })
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

function runLocalAutomationCommand(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof execFile> | null = null
    let settled = false

    const finish = (error: Error | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      if (error) {
        reject(error)
        return
      }
      resolve()
    }

    // Why: local automation mutations back UI actions; a wedged CLI must not
    // keep create/edit/run/delete pending after Node signals a timeout.
    const timeout = setTimeout(() => {
      child?.kill()
      finish(
        new Error(
          `Local automation command timed out after ${LOCAL_AUTOMATION_COMMAND_TIMEOUT_MS}ms.`
        )
      )
    }, LOCAL_AUTOMATION_COMMAND_TIMEOUT_MS)

    try {
      child = execFile(
        command,
        args,
        { encoding: 'utf-8', timeout: LOCAL_AUTOMATION_COMMAND_TIMEOUT_MS },
        (error) => {
          finish(error ?? null)
        }
      )
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

async function readLocalHermesJobs(home: string = getActiveHermesHome()): Promise<unknown[]> {
  const hermesJobsFile = getHermesJobsFile(home)
  if (!existsSync(hermesJobsFile)) {
    return []
  }
  const content = await readFile(hermesJobsFile, 'utf-8')
  const parsed = JSON.parse(content) as unknown
  const jobs = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.jobs)
      ? parsed.jobs
      : []
  // Why: run_count/runs come from the Hermes cron-output reader, which is keyed
  // to the *active* Hermes home (hermes-cron-output.ts). Only enrich when this
  // home IS the active one; for a per-instance manager pointed at a different
  // home, leave the job record's own run_count so the active instance's run
  // history is never attributed to another home.
  const canEnrichRunCount = home === getActiveHermesHome()
  return Promise.all(
    jobs.map(async (job) => {
      if (!isRecord(job) || !canEnrichRunCount) {
        return job
      }
      const jobId = typeof job.id === 'string' ? job.id : null
      if (!jobId) {
        return job
      }
      const runsPage = await readHermesCronOutputRunsPage(jobId, { page: 1, pageSize: 0 })
      return {
        ...job,
        run_count: runsPage.total,
        runs: []
      }
    })
  )
}

async function readLocalOpenClawJobs(): Promise<unknown[]> {
  if (!existsSync(OPENCLAW_JOBS_FILE)) {
    return []
  }
  const content = await readFile(OPENCLAW_JOBS_FILE, 'utf-8')
  const parsed = JSON.parse(content) as unknown
  return isRecord(parsed) && Array.isArray(parsed.jobs) ? parsed.jobs : []
}

async function buildLocalHermesManager(input: {
  managerId: string
  label: string
  targetLabel: string
  home: string
  /** Hermes CLI to probe/run (issue #12): the instance's wrapper path or, when
   *  unset, the bare `hermes` on PATH. */
  command?: string | null
  /** When true (generic manager) return null if nothing was found, to avoid
   *  cluttering the list. A configured instance always shows. */
  hideWhenEmpty: boolean
}): Promise<ExternalAutomationManager | null> {
  const command = input.command?.trim() || 'hermes'
  const [hermesAvailableResult, jobsResult] = await Promise.allSettled([
    isCommandOnPath(command),
    readLocalHermesJobs(input.home)
  ])
  const hermesAvailable =
    hermesAvailableResult.status === 'fulfilled' && hermesAvailableResult.value
  const jobs = jobsResult.status === 'fulfilled' ? jobsResult.value : []
  const readError = jobsResult.status === 'rejected' ? String(jobsResult.reason) : null
  if (input.hideWhenEmpty && !hermesAvailable && jobs.length === 0 && !readError) {
    return null
  }
  // Why (issue #9): local mutations run `hermes` with no home override, so they
  // always target the active home. A manager pointed at a different home is
  // read-only — otherwise create/edit/delete would silently write the active
  // home's job list instead of this instance's.
  const isActiveHome = input.home === getActiveHermesHome()
  return {
    id: input.managerId,
    provider: 'hermes',
    label: input.label,
    targetLabel: input.targetLabel,
    target: { type: 'local' },
    status: readError ? 'unavailable' : 'available',
    error:
      readError ??
      (!isActiveHome
        ? 'Read-only: managing jobs in a non-active Hermes home is not supported. Make this instance active to manage its jobs.'
        : hermesAvailable
          ? null
          : 'Hermes jobs were found, but the hermes CLI is not on PATH.'),
    canManage: isActiveHome && !readError && hermesAvailable,
    jobs: mapHermesJobs(input.managerId, jobs)
  }
}

async function listLocalHermesManager(): Promise<ExternalAutomationManager | null> {
  return buildLocalHermesManager({
    managerId: 'hermes:local',
    label: 'Hermes on this computer',
    targetLabel: 'this computer',
    home: getActiveHermesHome(),
    hideWhenEmpty: true
  })
}

async function listLocalOpenClawManager(): Promise<ExternalAutomationManager | null> {
  const [openClawAvailableResult, jobsResult] = await Promise.allSettled([
    isCommandOnPath('openclaw'),
    readLocalOpenClawJobs()
  ])
  const openClawAvailable =
    openClawAvailableResult.status === 'fulfilled' && openClawAvailableResult.value
  const jobs = jobsResult.status === 'fulfilled' ? jobsResult.value : []
  const readError = jobsResult.status === 'rejected' ? String(jobsResult.reason) : null
  if (!openClawAvailable && jobs.length === 0 && !readError) {
    return null
  }
  const managerId = 'openclaw:local'
  return {
    id: managerId,
    provider: 'openclaw',
    label: 'OpenClaw on this computer',
    targetLabel: 'this computer',
    target: { type: 'local' },
    status: readError ? 'unavailable' : 'available',
    error:
      readError ??
      (openClawAvailable ? null : 'OpenClaw jobs were found, but the openclaw CLI is not on PATH.'),
    canManage: !readError && openClawAvailable,
    jobs: mapOpenClawJobs(managerId, jobs)
  }
}

function remoteRelayErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('-32601') || /method not found/i.test(message)) {
    return 'Remote relay does not support external automation management. Reconnect the SSH target to deploy the latest relay.'
  }
  return message
}

async function listRemoteHermesManager(target: SshTarget): Promise<ExternalAutomationManager> {
  return listRemoteManager(target, 'hermes')
}

async function listRemoteOpenClawManager(target: SshTarget): Promise<ExternalAutomationManager> {
  return listRemoteManager(target, 'openclaw')
}

async function listRemoteManager(
  target: SshTarget,
  provider: ExternalAutomationProvider,
  overrides?: { managerId?: string; label?: string; command?: string | null }
): Promise<ExternalAutomationManager> {
  const providerLabel = provider === 'hermes' ? 'Hermes' : 'OpenClaw'
  const managerProviderId = overrides?.managerId ?? `${provider}:ssh:${target.id}`
  const label = overrides?.label ?? `${providerLabel} on ${target.label}`
  // Why (issue #12): forward the instance's custom CLI path so the relay probes
  // and runs that wrapper instead of the bare `hermes` on the remote PATH (the
  // "Hermes CLI is not on the remote PATH" error). Older relays ignore it.
  const command = overrides?.command?.trim() || null
  const mux = getActiveMultiplexer(target.id)
  if (!mux || mux.isDisposed()) {
    return {
      id: managerProviderId,
      provider,
      label,
      targetLabel: target.label,
      target: { type: 'ssh', connectionId: target.id },
      status: 'unavailable',
      error: 'SSH target is not connected.',
      canManage: false,
      jobs: []
    }
  }
  try {
    const result = (await mux.request('externalAutomations.list', {
      provider,
      ...(command ? { command } : {})
    })) as {
      jobs?: unknown[]
      hermesAvailable?: boolean
      openclawAvailable?: boolean
      error?: string | null
    }
    const commandAvailable =
      provider === 'hermes' ? result.hermesAvailable === true : result.openclawAvailable === true
    const readError = result.error ?? null
    return {
      id: managerProviderId,
      provider,
      label,
      targetLabel: target.label,
      target: { type: 'ssh', connectionId: target.id },
      status: readError ? 'unavailable' : 'available',
      error:
        readError ?? (commandAvailable ? null : `${providerLabel} CLI is not on the remote PATH.`),
      canManage: !readError && commandAvailable,
      jobs:
        provider === 'hermes'
          ? mapHermesJobs(managerProviderId, result.jobs ?? [])
          : mapOpenClawJobs(managerProviderId, result.jobs ?? [])
    }
  } catch (error) {
    return {
      id: managerProviderId,
      provider,
      label,
      targetLabel: target.label,
      target: { type: 'ssh', connectionId: target.id },
      status: 'unavailable',
      error: remoteRelayErrorMessage(error),
      canManage: false,
      jobs: []
    }
  }
}

/** Build the dedicated automation manager for a single configured Hermes
 *  instance (issue #9). Remote instances route over their bound SSH target's
 *  relay; local instances read their own home. The remote relay still reads the
 *  remote host's default Hermes home — a per-instance HERMES_HOME override on the
 *  relay is out of scope here. */
async function listHermesInstanceManager(
  instance: HermesInstance,
  sshTargets: SshTarget[]
): Promise<ExternalAutomationManager> {
  const managerId = `${HERMES_INSTANCE_MANAGER_ID_PREFIX}${instance.id}`
  const label = `Hermes — ${instance.name.trim()}`
  const command = resolveHermesInstanceCommand(instance)
  const connectionId = normalizeHermesInstanceConnectionId(instance.connectionId)
  if (connectionId) {
    const target = sshTargets.find((candidate) => candidate.id === connectionId)
    if (!target) {
      return {
        id: managerId,
        provider: 'hermes',
        label,
        targetLabel: connectionId,
        target: { type: 'ssh', connectionId },
        status: 'unavailable',
        error: `SSH connection "${connectionId}" is no longer configured.`,
        canManage: false,
        jobs: []
      }
    }
    // Why (issue #12): forward the instance's wrapper path so the remote relay
    // finds it even when it is not on the remote PATH.
    return listRemoteManager(target, 'hermes', { managerId, label, command })
  }
  // Why: instance.home is the operator's own machine-local setting (same trust
  // boundary as getActiveHermesHome() and the OpenClaw home), not external
  // input — it is only joined onto for reads on the user's own filesystem, so
  // there is no traversal privilege boundary to sanitize here.
  const home = instance.home.trim() || getActiveHermesHome()
  // Why: a configured instance always surfaces (hideWhenEmpty:false), unlike the
  // generic local manager which is hidden when nothing is found.
  const manager = await buildLocalHermesManager({
    managerId,
    label,
    targetLabel: instance.home.trim() || 'this computer',
    home,
    // Why (issue #12): probe/run the instance's own wrapper when it pins a path.
    command,
    hideWhenEmpty: false
  })
  // buildLocalHermesManager only returns null when hideWhenEmpty is true.
  return manager as ExternalAutomationManager
}

/** Configured Hermes instances eligible for a dedicated manager: same name-trim
 *  rule as the agent picker (buildHermesInstanceAgentEntries) so half-filled
 *  drafts never appear. */
function getConfiguredHermesInstances(store: Store): HermesInstance[] {
  const instances = store.getSettings?.()?.hermesInstances ?? []
  return instances.filter((instance) => instance.name.trim().length > 0)
}

export async function listExternalAutomationManagers(
  store: Store
): Promise<ExternalAutomationManager[]> {
  const sshTargets = store.getSshTargets()
  const instances = getConfiguredHermesInstances(store)
  // Why (issue #14): each configured Hermes instance defines its own binary
  // (cliPath) and surfaces a dedicated manager that forwards it. The generic
  // Hermes manager hardcodes a bare `hermes` probe and cannot know an instance's
  // binary, so where an instance already covers a target the generic manager
  // only adds a misleading "Hermes CLI is not on the remote PATH" duplicate
  // (the operator reported two `bootstrap` sources for this reason). Suppress
  // the generic Hermes manager for covered targets — reversing the earlier
  // keep-both decision — while keeping it for hosts (and local) WITHOUT a
  // configured instance as the ad-hoc fallback. OpenClaw is unaffected.
  const instanceConnectionIds = new Set(
    instances
      .map((instance) => normalizeHermesInstanceConnectionId(instance.connectionId))
      .filter((connectionId): connectionId is string => connectionId !== null)
  )
  const hasLocalHermesInstance = instances.some(
    (instance) => normalizeHermesInstanceConnectionId(instance.connectionId) === null
  )
  const [localHermes, localOpenClaw, remote, instanceManagers] = await Promise.all([
    hasLocalHermesInstance ? Promise.resolve(null) : listLocalHermesManager(),
    listLocalOpenClawManager(),
    Promise.all(
      sshTargets.flatMap((target) => [
        instanceConnectionIds.has(target.id)
          ? Promise.resolve(null)
          : listRemoteHermesManager(target),
        listRemoteOpenClawManager(target)
      ])
    ),
    Promise.all(instances.map((instance) => listHermesInstanceManager(instance, sshTargets)))
  ])
  return [
    ...(localHermes ? [localHermes] : []),
    ...(localOpenClaw ? [localOpenClaw] : []),
    ...remote.filter((manager): manager is ExternalAutomationManager => manager !== null),
    ...instanceManagers
  ]
}

export async function listExternalAutomationRuns(
  input: ExternalAutomationRunsInput
): Promise<ExternalAutomationRunsPage> {
  if (!EXTERNAL_JOB_ID_PATTERN.test(input.jobId)) {
    throw new Error('Invalid external automation job ID.')
  }
  const page = Number.isFinite(input.page) ? Math.max(1, Math.floor(input.page)) : 1
  const pageSize = Number.isFinite(input.pageSize)
    ? Math.min(100, Math.max(1, Math.floor(input.pageSize)))
    : 25
  if (input.provider !== 'hermes') {
    return {
      managerId: input.managerId,
      provider: input.provider,
      target: input.target,
      jobId: input.jobId,
      page,
      pageSize,
      total: 0,
      runs: []
    }
  }
  if (input.target.type === 'local') {
    const result = await readHermesCronOutputRunsPage(input.jobId, { page, pageSize })
    return {
      managerId: input.managerId,
      provider: input.provider,
      target: input.target,
      jobId: input.jobId,
      page,
      pageSize,
      total: result.total,
      runs: mapHermesJobs(input.managerId, [{ id: input.jobId, runs: result.runs }])[0]?.runs ?? []
    }
  }
  const mux = getActiveMultiplexer(input.target.connectionId)
  if (!mux || mux.isDisposed()) {
    throw new Error(`SSH target "${input.target.connectionId}" is not connected.`)
  }
  const result = (await mux.request('externalAutomations.runs', {
    provider: input.provider,
    jobId: input.jobId,
    page,
    pageSize
  })) as { total?: number; runs?: unknown[] }
  return {
    managerId: input.managerId,
    provider: input.provider,
    target: input.target,
    jobId: input.jobId,
    page,
    pageSize,
    total: typeof result.total === 'number' && Number.isFinite(result.total) ? result.total : 0,
    runs:
      mapHermesJobs(input.managerId, [{ id: input.jobId, runs: result.runs ?? [] }])[0]?.runs ?? []
  }
}

function hermesCommandForAction(action: ExternalAutomationAction): string {
  switch (action) {
    case 'pause':
      return 'pause'
    case 'resume':
      return 'resume'
    case 'run':
      return 'run'
    case 'delete':
      return 'remove'
  }
}

function openClawCommandForAction(action: ExternalAutomationAction): string {
  switch (action) {
    case 'pause':
      return 'disable'
    case 'resume':
      return 'enable'
    case 'run':
      return 'run'
    case 'delete':
      return 'rm'
  }
}

function normalizeHermesCronMutationInput(input: ExternalAutomationCreateInput): {
  name: string
  prompt: string
  schedule: string
  workdir: string | null
} {
  if (input.provider !== 'hermes') {
    throw new Error('Only Hermes cron creation and editing are supported.')
  }
  const name = input.name.trim()
  const prompt = input.prompt.trim()
  const schedule = input.schedule.trim()
  const workdir = input.workdir?.trim() || null
  if (!prompt) {
    throw new Error('Hermes cron requires a prompt.')
  }
  if (!schedule) {
    throw new Error('Hermes cron requires a schedule.')
  }
  return {
    name: name || prompt.slice(0, 50).trim() || 'Hermes cron',
    prompt,
    schedule,
    workdir
  }
}

function hermesCronCreateArgs(input: {
  name: string
  prompt: string
  schedule: string
  workdir: string | null
}): string[] {
  const args = [
    'cron',
    'create',
    input.schedule,
    input.prompt,
    '--name',
    input.name,
    '--deliver',
    'local'
  ]
  if (input.workdir) {
    args.push('--workdir', input.workdir)
  }
  return args
}

function hermesCronEditArgs(
  jobId: string,
  input: {
    name: string
    prompt: string
    schedule: string
    workdir: string | null
  }
): string[] {
  const args = [
    'cron',
    'edit',
    jobId,
    '--schedule',
    input.schedule,
    '--prompt',
    input.prompt,
    '--name',
    input.name
  ]
  if (input.workdir) {
    args.push('--workdir', input.workdir)
  }
  return args
}

export async function createExternalAutomation(
  input: ExternalAutomationCreateInput,
  store: Store
): Promise<void> {
  const normalized = normalizeHermesCronMutationInput(input)
  // Why (issue #12): a per-instance manager with a custom CLI path must run that
  // wrapper, not the bare `hermes`, both locally and over the relay.
  const command = resolveManagerHermesCliPath(store, input.managerId)
  if (input.target.type === 'local') {
    await runLocalAutomationCommand(command ?? 'hermes', hermesCronCreateArgs(normalized))
    clearHermesCronOutputRunCountCache()
    return
  }
  const mux = getActiveMultiplexer(input.target.connectionId)
  if (!mux || mux.isDisposed()) {
    throw new Error(`SSH target "${input.target.connectionId}" is not connected.`)
  }
  await mux.request('externalAutomations.create', {
    provider: input.provider,
    ...(command ? { command } : {}),
    ...normalized
  })
}

export async function updateExternalAutomation(
  input: ExternalAutomationUpdateInput,
  store: Store
): Promise<void> {
  if (!EXTERNAL_JOB_ID_PATTERN.test(input.jobId)) {
    throw new Error('Invalid external automation job ID.')
  }
  const normalized = normalizeHermesCronMutationInput(input)
  const command = resolveManagerHermesCliPath(store, input.managerId)
  if (input.target.type === 'local') {
    await runLocalAutomationCommand(
      command ?? 'hermes',
      hermesCronEditArgs(input.jobId, normalized)
    )
    clearHermesCronOutputRunCountCache(input.jobId)
    return
  }
  const mux = getActiveMultiplexer(input.target.connectionId)
  if (!mux || mux.isDisposed()) {
    throw new Error(`SSH target "${input.target.connectionId}" is not connected.`)
  }
  await mux.request('externalAutomations.update', {
    provider: input.provider,
    jobId: input.jobId,
    ...(command ? { command } : {}),
    ...normalized
  })
}

export async function runExternalAutomationAction(
  input: ExternalAutomationActionInput,
  store: Store
): Promise<void> {
  if (!EXTERNAL_JOB_ID_PATTERN.test(input.jobId)) {
    throw new Error('Invalid external automation job ID.')
  }
  const cronAction =
    input.provider === 'hermes'
      ? hermesCommandForAction(input.action)
      : openClawCommandForAction(input.action)
  // Why (issue #12): a per-instance manager runs its custom Hermes wrapper; the
  // generic/openclaw managers fall back to the bare provider command.
  const cliCommand = resolveManagerHermesCliPath(store, input.managerId) ?? input.provider
  if (input.target.type === 'local') {
    await runLocalAutomationCommand(cliCommand, ['cron', cronAction, input.jobId])
    if (input.provider === 'hermes') {
      clearHermesCronOutputRunCountCache(input.jobId)
    }
    return
  }
  const mux = getActiveMultiplexer(input.target.connectionId)
  if (!mux || mux.isDisposed()) {
    throw new Error(`SSH target "${input.target.connectionId}" is not connected.`)
  }
  const remoteCommand = resolveManagerHermesCliPath(store, input.managerId)
  await mux.request('externalAutomations.act', {
    provider: input.provider,
    action: input.action,
    jobId: input.jobId,
    ...(remoteCommand ? { command: remoteCommand } : {})
  })
}
