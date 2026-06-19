import { describe, expect, it } from 'vitest'
import {
  applyHermesInstanceCommandOverride,
  buildHermesInstanceAgentEntries,
  buildHermesInstanceCommandOverride,
  buildHermesInstanceLaunchEnv,
  HERMES_INSTANCE_AGENT_ID_PREFIX,
  isHermesInstanceAgentSelectionId,
  normalizeHermesInstanceConnectionId,
  parseHermesInstanceAgentSelectionId,
  resolveHermesInstanceById,
  resolveHermesInstanceCommand,
  resolveHermesInstanceForSelection,
  toHermesInstanceAgentSelectionId
} from './hermes-instance-agent'
import type { HermesInstance } from './types'

const instances: HermesInstance[] = [
  { id: 'one', name: 'Personal', home: '/home/me/.hermes' },
  { id: 'two', name: 'Work bot', home: '', connectionId: 'devbox' },
  { id: 'blank', name: '   ', home: '/x' }
]

describe('hermes instance agent selection ids', () => {
  it('round-trips an instance id through the composite selection id', () => {
    const selectionId = toHermesInstanceAgentSelectionId('abc')
    expect(selectionId).toBe(`${HERMES_INSTANCE_AGENT_ID_PREFIX}abc`)
    expect(isHermesInstanceAgentSelectionId(selectionId)).toBe(true)
    expect(parseHermesInstanceAgentSelectionId(selectionId)).toBe('abc')
  })

  it('treats a plain agent id as not an instance selection', () => {
    expect(isHermesInstanceAgentSelectionId('hermes')).toBe(false)
    expect(parseHermesInstanceAgentSelectionId('hermes')).toBeNull()
    expect(parseHermesInstanceAgentSelectionId(null)).toBeNull()
    expect(parseHermesInstanceAgentSelectionId(HERMES_INSTANCE_AGENT_ID_PREFIX)).toBeNull()
  })
})

describe('buildHermesInstanceAgentEntries', () => {
  it('builds one entry per named instance and skips blank-name rows', () => {
    const entries = buildHermesInstanceAgentEntries(instances)
    expect(entries).toEqual([
      {
        selectionId: 'hermes-instance:one',
        instanceId: 'one',
        label: 'Personal',
        home: '/home/me/.hermes',
        connectionId: null
      },
      {
        selectionId: 'hermes-instance:two',
        instanceId: 'two',
        label: 'Work bot',
        home: '',
        connectionId: 'devbox'
      }
    ])
  })
})

describe('resolveHermesInstanceForSelection / ById', () => {
  it('resolves a selection id to its instance', () => {
    expect(resolveHermesInstanceForSelection('hermes-instance:two', instances)?.id).toBe('two')
  })

  it('returns null for a plain agent or unknown instance', () => {
    expect(resolveHermesInstanceForSelection('hermes', instances)).toBeNull()
    expect(resolveHermesInstanceForSelection('hermes-instance:missing', instances)).toBeNull()
  })

  it('resolves a companion instance id directly', () => {
    expect(resolveHermesInstanceById('one', instances)?.name).toBe('Personal')
    expect(resolveHermesInstanceById('', instances)).toBeNull()
  })
})

describe('normalizeHermesInstanceConnectionId', () => {
  it('trims and nulls empty values', () => {
    expect(normalizeHermesInstanceConnectionId('  devbox ')).toBe('devbox')
    expect(normalizeHermesInstanceConnectionId('   ')).toBeNull()
    expect(normalizeHermesInstanceConnectionId(undefined)).toBeNull()
  })
})

describe('buildHermesInstanceLaunchEnv', () => {
  it('sets HERMES_HOME only when the instance pins a home', () => {
    expect(buildHermesInstanceLaunchEnv({ home: '/srv/hermes' })).toEqual({
      HERMES_HOME: '/srv/hermes'
    })
    expect(buildHermesInstanceLaunchEnv({ home: '   ' })).toEqual({})
  })
})

describe('resolveHermesInstanceCommand', () => {
  it('returns the trimmed cliPath or null', () => {
    expect(resolveHermesInstanceCommand({ cliPath: '  /opt/hermes  ' })).toBe('/opt/hermes')
    expect(resolveHermesInstanceCommand({ cliPath: '   ' })).toBeNull()
    expect(resolveHermesInstanceCommand({})).toBeNull()
    expect(resolveHermesInstanceCommand(null)).toBeNull()
  })
})

describe('buildHermesInstanceCommandOverride', () => {
  it('keeps the base launch flags after the custom CLI path', () => {
    expect(buildHermesInstanceCommandOverride({ cliPath: '/opt/hermes/bin/hermes' })).toBe(
      '/opt/hermes/bin/hermes --tui'
    )
  })

  it('double-quotes a path containing whitespace', () => {
    expect(buildHermesInstanceCommandOverride({ cliPath: '/Apps/My Hermes/hermes' })).toBe(
      '"/Apps/My Hermes/hermes" --tui'
    )
  })

  it('returns null when no cliPath is set', () => {
    expect(buildHermesInstanceCommandOverride({ cliPath: '   ' })).toBeNull()
    expect(buildHermesInstanceCommandOverride({})).toBeNull()
  })
})

describe('applyHermesInstanceCommandOverride', () => {
  it('overrides the hermes command for an instance with a cliPath', () => {
    expect(
      applyHermesInstanceCommandOverride({ claude: 'claude' }, { cliPath: '/opt/hermes' })
    ).toEqual({ claude: 'claude', hermes: '/opt/hermes --tui' })
  })

  it('wins over a generic global hermes override', () => {
    expect(
      applyHermesInstanceCommandOverride({ hermes: 'hermes --tui' }, { cliPath: '/opt/hermes' })
    ).toEqual({ hermes: '/opt/hermes --tui' })
  })

  it('returns the base map unchanged without an instance or cliPath', () => {
    expect(applyHermesInstanceCommandOverride({ hermes: 'x' }, null)).toEqual({ hermes: 'x' })
    expect(applyHermesInstanceCommandOverride(undefined, { cliPath: '' })).toEqual({})
  })
})
