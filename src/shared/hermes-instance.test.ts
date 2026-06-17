import { describe, expect, it } from 'vitest'
import {
  getDefaultHermesInstances,
  normalizeActiveHermesInstanceId,
  normalizeHermesInstances,
  resolveActiveHermesInstance
} from './hermes-instance'
import type { HermesInstance } from './types'

function instance(overrides: Partial<HermesInstance> = {}): HermesInstance {
  return { id: 'hermes-1', name: 'Personal', home: '/home/me/.hermes', ...overrides }
}

describe('normalizeHermesInstances', () => {
  it('returns the empty default when input is not an array', () => {
    expect(normalizeHermesInstances(undefined)).toEqual(getDefaultHermesInstances())
    expect(normalizeHermesInstances(null)).toEqual([])
    expect(normalizeHermesInstances('nope')).toEqual([])
  })

  it('trims fields and drops non-object rows', () => {
    const result = normalizeHermesInstances([
      { id: ' hermes-1 ', name: '  Work  ', home: '  /srv/hermes  ' },
      'garbage',
      42,
      null
    ])
    expect(result).toEqual([{ id: 'hermes-1', name: 'Work', home: '/srv/hermes' }])
  })

  it('keeps an incomplete row so a freshly added instance is not deleted mid-edit', () => {
    expect(normalizeHermesInstances([{ id: 'hermes-9', name: '', home: '' }])).toEqual([
      { id: 'hermes-9', name: '', home: '' }
    ])
  })

  it('skips fully empty rows with no id, name, or home', () => {
    expect(normalizeHermesInstances([{ enabled: true }])).toEqual([])
  })

  it('synthesizes a stable id when missing', () => {
    const result = normalizeHermesInstances([{ name: 'No id', home: '/x' }])
    expect(result[0]?.id).toBe('hermes-instance-1')
  })

  it('carries a trimmed connectionId and omits it when empty', () => {
    const result = normalizeHermesInstances([
      { id: 'a', name: 'Remote', home: '', connectionId: '  devbox  ' },
      { id: 'b', name: 'Local', home: '/x', connectionId: '   ' },
      { id: 'c', name: 'Plain', home: '/y' }
    ])
    expect(result).toEqual([
      { id: 'a', name: 'Remote', home: '', connectionId: 'devbox' },
      { id: 'b', name: 'Local', home: '/x' },
      { id: 'c', name: 'Plain', home: '/y' }
    ])
  })

  it('carries a trimmed cliPath and omits it when empty (issue #12)', () => {
    const result = normalizeHermesInstances([
      { id: 'a', name: 'Wrapped', home: '', cliPath: '  /opt/hermes/bin/hermes  ' },
      { id: 'b', name: 'Default', home: '/x', cliPath: '   ' },
      { id: 'c', name: 'Plain', home: '/y' }
    ])
    expect(result).toEqual([
      { id: 'a', name: 'Wrapped', home: '', cliPath: '/opt/hermes/bin/hermes' },
      { id: 'b', name: 'Default', home: '/x' },
      { id: 'c', name: 'Plain', home: '/y' }
    ])
  })

  it('de-duplicates colliding ids', () => {
    const result = normalizeHermesInstances([
      { id: 'dup', name: 'A', home: '/a' },
      { id: 'dup', name: 'B', home: '/b' }
    ])
    expect(result.map((entry) => entry.id)).toEqual(['dup', 'dup-2'])
  })
})

describe('normalizeActiveHermesInstanceId', () => {
  const instances = [instance({ id: 'hermes-1' }), instance({ id: 'hermes-2' })]

  it('keeps an id that points at a defined instance', () => {
    expect(normalizeActiveHermesInstanceId('hermes-2', instances)).toBe('hermes-2')
  })

  it('drops a stale id that no longer matches any instance', () => {
    expect(normalizeActiveHermesInstanceId('hermes-gone', instances)).toBeNull()
  })

  it('returns null for non-string input', () => {
    expect(normalizeActiveHermesInstanceId(undefined, instances)).toBeNull()
    expect(normalizeActiveHermesInstanceId(123, instances)).toBeNull()
  })
})

describe('resolveActiveHermesInstance', () => {
  const instances = [instance({ id: 'hermes-1' }), instance({ id: 'hermes-2', home: '/b' })]

  it('returns the matching instance', () => {
    expect(resolveActiveHermesInstance(instances, 'hermes-2')?.home).toBe('/b')
  })

  it('returns null when no id is active', () => {
    expect(resolveActiveHermesInstance(instances, null)).toBeNull()
  })

  it('returns null when the active id matches nothing', () => {
    expect(resolveActiveHermesInstance(instances, 'missing')).toBeNull()
  })
})
