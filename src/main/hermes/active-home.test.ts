import { homedir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyHermesInstanceSettings,
  getActiveHermesHome,
  setActiveHermesHomeOverride
} from './active-home'

afterEach(() => {
  // Reset the process-wide override so tests stay isolated.
  setActiveHermesHomeOverride(null)
})

describe('getActiveHermesHome', () => {
  it('defaults to ~/.hermes when no override and no env var', () => {
    expect(getActiveHermesHome({})).toBe(join(homedir(), '.hermes'))
  })

  it('uses $HERMES_HOME when set and no override', () => {
    expect(getActiveHermesHome({ HERMES_HOME: '/srv/hermes' })).toBe('/srv/hermes')
  })

  it('lets the active-instance override win over the env var', () => {
    setActiveHermesHomeOverride('/opt/work-hermes')
    expect(getActiveHermesHome({ HERMES_HOME: '/srv/hermes' })).toBe('/opt/work-hermes')
  })

  it('treats a blank override as no override', () => {
    setActiveHermesHomeOverride('   ')
    expect(getActiveHermesHome({})).toBe(join(homedir(), '.hermes'))
  })
})

describe('applyHermesInstanceSettings', () => {
  it('sets the override to the active instance home', () => {
    applyHermesInstanceSettings({
      hermesInstances: [
        { id: 'a', name: 'A', home: '/home/a/.hermes' },
        { id: 'b', name: 'B', home: '/home/b/.hermes' }
      ],
      activeHermesInstanceId: 'b'
    })
    expect(getActiveHermesHome({})).toBe('/home/b/.hermes')
  })

  it('clears the override when no instance is active', () => {
    setActiveHermesHomeOverride('/stale')
    applyHermesInstanceSettings({
      hermesInstances: [{ id: 'a', name: 'A', home: '/home/a/.hermes' }],
      activeHermesInstanceId: null
    })
    expect(getActiveHermesHome({})).toBe(join(homedir(), '.hermes'))
  })

  it('falls back to the default when the active instance has an empty home', () => {
    applyHermesInstanceSettings({
      hermesInstances: [{ id: 'a', name: 'Default profile', home: '' }],
      activeHermesInstanceId: 'a'
    })
    expect(getActiveHermesHome({ HERMES_HOME: '/srv/hermes' })).toBe('/srv/hermes')
  })
})
