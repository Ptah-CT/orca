import type { HermesInstance } from './types'

// Issue #9: configured Hermes instances surface as dedicated, launchable agents
// without widening the closed `TuiAgent` union (which is a strict key across
// TUI_AGENT_CONFIG, the catalog, detection, and switch-exhaustiveness lint).
// Instead, an instance is selected through a composite "selection id" that
// resolves back to the base `hermes` agent plus the chosen instance, and the
// instance id is persisted in a companion field alongside the base agent.

/** Prefix marking an agent-picker selection as a Hermes instance rather than a
 *  plain {@link import('./types').TuiAgent}. */
export const HERMES_INSTANCE_AGENT_ID_PREFIX = 'hermes-instance:'

/** The base agent every Hermes instance resolves to when launched. */
export const HERMES_INSTANCE_BASE_AGENT = 'hermes' as const

export type HermesInstanceAgentEntry = {
  /** Composite picker/selection id, e.g. `hermes-instance:<instanceId>`. */
  selectionId: string
  instanceId: string
  /** Display label for the agent row/pill. */
  label: string
  /** HERMES_HOME for the instance ('' = engine default). */
  home: string
  /** SshTarget id the instance runs on, or null when local. */
  connectionId: string | null
}

export function toHermesInstanceAgentSelectionId(instanceId: string): string {
  return `${HERMES_INSTANCE_AGENT_ID_PREFIX}${instanceId}`
}

export function isHermesInstanceAgentSelectionId(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(HERMES_INSTANCE_AGENT_ID_PREFIX)
}

/** Extract the instance id from a composite selection id, or null when the value
 *  is a plain agent id (or malformed). */
export function parseHermesInstanceAgentSelectionId(
  value: string | null | undefined
): string | null {
  if (!isHermesInstanceAgentSelectionId(value)) {
    return null
  }
  const instanceId = (value as string).slice(HERMES_INSTANCE_AGENT_ID_PREFIX.length).trim()
  return instanceId.length > 0 ? instanceId : null
}

/** Normalize a raw connectionId to null when empty/unset. */
export function normalizeHermesInstanceConnectionId(
  connectionId: string | null | undefined
): string | null {
  const trimmed = typeof connectionId === 'string' ? connectionId.trim() : ''
  return trimmed.length > 0 ? trimmed : null
}

/** Build the launchable agent entries for a list of configured instances.
 *  Skips rows without a usable name so half-filled drafts never appear as
 *  agents. Label falls back to the instance id when the name is blank. */
export function buildHermesInstanceAgentEntries(
  instances: HermesInstance[]
): HermesInstanceAgentEntry[] {
  const entries: HermesInstanceAgentEntry[] = []
  for (const instance of instances) {
    const name = instance.name.trim()
    if (!name) {
      continue
    }
    entries.push({
      selectionId: toHermesInstanceAgentSelectionId(instance.id),
      instanceId: instance.id,
      label: name,
      home: instance.home,
      connectionId: normalizeHermesInstanceConnectionId(instance.connectionId)
    })
  }
  return entries
}

/** Resolve a selection id (or a bare instance id) to its instance, or null when
 *  it is not a Hermes-instance selection / no longer points at a defined one. */
export function resolveHermesInstanceForSelection(
  selectionId: string | null | undefined,
  instances: HermesInstance[]
): HermesInstance | null {
  const instanceId = parseHermesInstanceAgentSelectionId(selectionId)
  if (!instanceId) {
    return null
  }
  return instances.find((instance) => instance.id === instanceId) ?? null
}

/** Resolve an instance id (companion field, not a composite selection) to its
 *  instance. */
export function resolveHermesInstanceById(
  instanceId: string | null | undefined,
  instances: HermesInstance[]
): HermesInstance | null {
  const trimmed = typeof instanceId === 'string' ? instanceId.trim() : ''
  if (!trimmed) {
    return null
  }
  return instances.find((instance) => instance.id === trimmed) ?? null
}

/** Extra launch environment for an instance: only sets HERMES_HOME when the
 *  instance pins a home, so an empty home keeps the target's default
 *  (~/.hermes or $HERMES_HOME) on whichever host the agent runs. */
export function buildHermesInstanceLaunchEnv(
  instance: Pick<HermesInstance, 'home'>
): Record<string, string> {
  const home = instance.home.trim()
  return home ? { HERMES_HOME: home } : {}
}
