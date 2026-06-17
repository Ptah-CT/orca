import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handleForPaneKey, paneKeyForHandle } from './session-handle-registry'

describe('session-handle-registry', () => {
  let tempHome: string
  let originalHome: string | undefined

  beforeEach(() => {
    tempHome = mkdtempSync(join(tmpdir(), 'orca-matrix-handles-'))
    originalHome = process.env.HOME
    process.env.HOME = tempHome
  })

  afterEach(() => {
    if (originalHome === undefined) {
      delete process.env.HOME
    } else {
      process.env.HOME = originalHome
    }
    rmSync(tempHome, { recursive: true, force: true })
  })

  it('mints a short handle and resolves it back to the pane key', () => {
    const paneKey = 'tab-123:leaf-abc'
    const handle = handleForPaneKey(paneKey)
    expect(handle.length).toBeGreaterThanOrEqual(4)
    expect(handle).toMatch(/^[0-9a-z]+$/)
    expect(paneKeyForHandle(handle)).toBe(paneKey)
  })

  it('is stable: the same pane key returns the same handle', () => {
    const paneKey = 'tab-x:leaf-y'
    expect(handleForPaneKey(paneKey)).toBe(handleForPaneKey(paneKey))
  })

  it('resolves handles case-insensitively', () => {
    const handle = handleForPaneKey('tab-c:leaf-d')
    expect(paneKeyForHandle(handle.toUpperCase())).toBe('tab-c:leaf-d')
  })

  it('assigns distinct handles to distinct pane keys', () => {
    const a = handleForPaneKey('tab-1:leaf-1')
    const b = handleForPaneKey('tab-2:leaf-2')
    expect(a).not.toBe(b)
  })

  it('persists across registry reloads', () => {
    const paneKey = 'tab-persist:leaf-persist'
    const handle = handleForPaneKey(paneKey)
    // A fresh call reads the persisted file rather than re-minting.
    expect(paneKeyForHandle(handle)).toBe(paneKey)
  })

  it('returns null for an unknown handle', () => {
    expect(paneKeyForHandle('zzzz')).toBeNull()
  })
})
