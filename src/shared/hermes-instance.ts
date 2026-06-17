import type { HermesInstance } from './types'

const MAX_HERMES_INSTANCES = 50
const MAX_HERMES_INSTANCE_NAME_LENGTH = 120
const MAX_HERMES_INSTANCE_ID_LENGTH = 120
const MAX_HERMES_INSTANCE_HOME_LENGTH = 1024
const MAX_HERMES_INSTANCE_CLI_PATH_LENGTH = 1024
const MAX_HERMES_INSTANCE_CONNECTION_ID_LENGTH = 200

const DEFAULT_HERMES_INSTANCES: HermesInstance[] = []

export function getDefaultHermesInstances(): HermesInstance[] {
  return DEFAULT_HERMES_INSTANCES.map((instance) => ({ ...instance }))
}

export function normalizeHermesInstances(input: unknown): HermesInstance[] {
  if (!Array.isArray(input)) {
    return getDefaultHermesInstances()
  }

  const normalized: HermesInstance[] = []
  const seenIds = new Set<string>()

  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue
    }
    const record = item as Record<string, unknown>
    const hasName = typeof record.name === 'string'
    const hasHome = typeof record.home === 'string'
    const rawId = typeof record.id === 'string' ? record.id.trim() : ''
    // Why: settings saves on every edit; preserve incomplete rows so a newly
    // added instance is not deleted before the user fills in its fields.
    if (!hasName && !hasHome && !rawId) {
      continue
    }

    // Why: connectionId references an SshTarget by id; we cannot validate it
    // against the live target list here (shared, no settings access), so store
    // the trimmed string and let the resolver fall back when it no longer
    // points at a defined target. Empty/missing = local.
    const rawConnectionId =
      typeof record.connectionId === 'string'
        ? record.connectionId.trim().slice(0, MAX_HERMES_INSTANCE_CONNECTION_ID_LENGTH)
        : ''

    // Why (issue #12): cliPath points at the instance's own Hermes wrapper when
    // it is not on PATH. Empty = the default `hermes`; omit the field when empty
    // so a default instance serializes identically to a pre-issue-12 one.
    const rawCliPath =
      typeof record.cliPath === 'string'
        ? record.cliPath.trim().slice(0, MAX_HERMES_INSTANCE_CLI_PATH_LENGTH)
        : ''

    const idBase = rawId || `hermes-instance-${normalized.length + 1}`
    let id = idBase.slice(0, MAX_HERMES_INSTANCE_ID_LENGTH)
    let suffix = 2
    while (seenIds.has(id)) {
      id = `${idBase.slice(0, MAX_HERMES_INSTANCE_ID_LENGTH - 4)}-${suffix}`
      suffix += 1
    }
    seenIds.add(id)

    normalized.push({
      id,
      name: (hasName ? String(record.name).trim() : '').slice(0, MAX_HERMES_INSTANCE_NAME_LENGTH),
      home: (hasHome ? String(record.home).trim() : '').slice(0, MAX_HERMES_INSTANCE_HOME_LENGTH),
      // Why: omit cliPath/connectionId when empty so a default local instance
      // serializes identically to a pre-issue-9/-12 instance (no settings churn).
      ...(rawCliPath ? { cliPath: rawCliPath } : {}),
      ...(rawConnectionId ? { connectionId: rawConnectionId } : {})
    })

    if (normalized.length >= MAX_HERMES_INSTANCES) {
      break
    }
  }

  return normalized
}

export function normalizeActiveHermesInstanceId(
  activeId: unknown,
  instances: HermesInstance[]
): string | null {
  if (typeof activeId !== 'string') {
    return null
  }
  const trimmed = activeId.trim()
  // Why: drop a stale selection that no longer points at a defined instance so
  // the resolver falls back cleanly to the default home instead of silently
  // pinning a deleted instance.
  return instances.some((instance) => instance.id === trimmed) ? trimmed : null
}

/** Resolve the active instance for a settings snapshot, or `null` when no
 *  instance is selected (keep the default ~/.hermes behavior). */
export function resolveActiveHermesInstance(
  instances: HermesInstance[],
  activeId: string | null
): HermesInstance | null {
  if (!activeId) {
    return null
  }
  return instances.find((instance) => instance.id === activeId) ?? null
}
