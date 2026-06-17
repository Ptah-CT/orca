import { homedir } from 'os'
import { join } from 'path'

import type { HermesInstance } from '../../shared/types'
import { resolveActiveHermesInstance } from '../../shared/hermes-instance'

// Why: every Hermes touchpoint (status hook, session scanner, automations/cron)
// used to resolve `$HERMES_HOME || ~/.hermes` independently. The active Hermes
// instance now drives a single process-wide override so switching instances in
// settings retargets all of them at once, without threading a home parameter
// through dozens of functions.
let activeHomeOverride: string | null = null

export function setActiveHermesHomeOverride(home: string | null): void {
  const trimmed = home?.trim()
  activeHomeOverride = trimmed ? trimmed : null
}

/** Effective Hermes home for the active instance. Falls back to `$HERMES_HOME`
 *  and then `~/.hermes` so behavior is unchanged when no instance is selected. */
export function getActiveHermesHome(env: NodeJS.ProcessEnv = process.env): string {
  if (activeHomeOverride) {
    return activeHomeOverride
  }
  const explicit = env.HERMES_HOME?.trim()
  return explicit ? explicit : join(homedir(), '.hermes')
}

/** Apply a settings snapshot's active-instance selection to the override. An
 *  instance with an empty `home` (or no selection) clears the override so the
 *  default home is used. */
export function applyHermesInstanceSettings(settings: {
  hermesInstances?: HermesInstance[]
  activeHermesInstanceId?: string | null
}): void {
  const active = resolveActiveHermesInstance(
    settings.hermesInstances ?? [],
    settings.activeHermesInstanceId ?? null
  )
  setActiveHermesHomeOverride(active?.home ?? null)
}
