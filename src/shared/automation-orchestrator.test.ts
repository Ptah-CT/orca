import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ORCHESTRATOR_DIR_NAME,
  isAbsoluteWorkingDir,
  isOrchestratorAutomation,
  resolveOrchestratorWorkingDir
} from './automation-orchestrator'

describe('isOrchestratorAutomation', () => {
  it('is true only for orchestrator workspace mode', () => {
    expect(isOrchestratorAutomation({ workspaceMode: 'orchestrator' })).toBe(true)
    expect(isOrchestratorAutomation({ workspaceMode: 'new_per_run' })).toBe(false)
    expect(isOrchestratorAutomation({ workspaceMode: 'existing' })).toBe(false)
  })
})

describe('resolveOrchestratorWorkingDir', () => {
  it('uses the explicit setting when set', () => {
    expect(
      resolveOrchestratorWorkingDir({
        orchestratorWorkingDir: '/srv/orchestrator',
        workspaceDir: '/home/me/orca/workspaces'
      })
    ).toBe('/srv/orchestrator')
  })

  it('trims whitespace and treats blank as unset', () => {
    expect(
      resolveOrchestratorWorkingDir({
        orchestratorWorkingDir: '   ',
        workspaceDir: '/home/me/orca/workspaces'
      })
    ).toBe(`/home/me/orca/workspaces/${DEFAULT_ORCHESTRATOR_DIR_NAME}`)
  })

  it('defaults to a subdir of workspaceDir on POSIX', () => {
    expect(
      resolveOrchestratorWorkingDir({
        orchestratorWorkingDir: null,
        workspaceDir: '/home/me/orca/workspaces/'
      })
    ).toBe(`/home/me/orca/workspaces/${DEFAULT_ORCHESTRATOR_DIR_NAME}`)
  })

  it('defaults to a subdir of workspaceDir on Windows', () => {
    expect(
      resolveOrchestratorWorkingDir({
        orchestratorWorkingDir: undefined,
        workspaceDir: 'C:\\Users\\me\\orca\\workspaces'
      })
    ).toBe(`C:\\Users\\me\\orca\\workspaces\\${DEFAULT_ORCHESTRATOR_DIR_NAME}`)
  })

  it('ignores a relative explicit path and falls back to the default (never returns relative)', () => {
    expect(
      resolveOrchestratorWorkingDir({
        orchestratorWorkingDir: 'relative/dir',
        workspaceDir: '/home/me/orca/workspaces'
      })
    ).toBe(`/home/me/orca/workspaces/${DEFAULT_ORCHESTRATOR_DIR_NAME}`)
  })

  it('accepts a Windows drive path as absolute', () => {
    expect(
      resolveOrchestratorWorkingDir({
        orchestratorWorkingDir: 'D:\\orchestrator',
        workspaceDir: 'C:\\ws'
      })
    ).toBe('D:\\orchestrator')
  })
})

describe('isAbsoluteWorkingDir', () => {
  it('recognizes POSIX, Windows drive, and UNC paths', () => {
    expect(isAbsoluteWorkingDir('/srv/x')).toBe(true)
    expect(isAbsoluteWorkingDir('C:\\x')).toBe(true)
    expect(isAbsoluteWorkingDir('C:/x')).toBe(true)
    expect(isAbsoluteWorkingDir('\\\\server\\share')).toBe(true)
  })

  it('rejects relative paths', () => {
    expect(isAbsoluteWorkingDir('x/y')).toBe(false)
    expect(isAbsoluteWorkingDir('./x')).toBe(false)
    expect(isAbsoluteWorkingDir('')).toBe(false)
  })
})
