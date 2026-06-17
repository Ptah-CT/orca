import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  packageNameFromSpecifier,
  isPackagedExternalSpecifier,
  resolvePackageJsonPath
} = require('../packaged-runtime-node-modules.cjs')

describe('packageNameFromSpecifier', () => {
  it('returns the bare name for an unscoped specifier', () => {
    expect(packageNameFromSpecifier('matrix-bot-sdk')).toBe('matrix-bot-sdk')
  })

  it('strips the subpath from an unscoped specifier', () => {
    expect(packageNameFromSpecifier('yaml/dist/index.js')).toBe('yaml')
  })

  it('keeps scope and name for a scoped specifier', () => {
    expect(packageNameFromSpecifier('@modelcontextprotocol/sdk')).toBe('@modelcontextprotocol/sdk')
  })

  it('strips the subpath from a scoped specifier', () => {
    expect(packageNameFromSpecifier('@matrix-org/matrix-sdk-crypto-nodejs/index.js')).toBe(
      '@matrix-org/matrix-sdk-crypto-nodejs'
    )
  })
})

describe('isPackagedExternalSpecifier', () => {
  it.each([
    ['./relative', false],
    ['../up', false],
    ['/absolute', false],
    ['node:fs', false],
    ['fs', false],
    ['electron', false],
    ['matrix-bot-sdk', true],
    ['@modelcontextprotocol/sdk', true]
  ])('classifies %s as external=%s', (specifier, expected) => {
    expect(isPackagedExternalSpecifier(specifier)).toBe(expected)
  })
})

describe('resolvePackageJsonPath', () => {
  let root

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-pkg-resolve-'))
  })

  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('returns the directly-nested package.json via the fast path', async () => {
    const fromDir = join(root, 'fast-path')
    const packageJsonPath = join(fromDir, 'node_modules', 'plainpkg', 'package.json')
    await mkdir(join(fromDir, 'node_modules', 'plainpkg'), { recursive: true })
    await writeFile(packageJsonPath, JSON.stringify({ name: 'plainpkg', version: '1.0.0' }))

    expect(resolvePackageJsonPath('plainpkg', fromDir)).toBe(packageJsonPath)
  })

  it('keeps the highest matching package.json for a dual ESM/CJS package', async () => {
    // An exports map without a "./package.json" entry forces the walk-up branch:
    // require.resolve('<pkg>/package.json') throws, so resolution falls back to
    // the entry point and walks up. The nested dist/cjs/package.json carries the
    // same "name" and must NOT win over the real package root.
    const base = join(root, 'walk-up')
    const packageDir = join(base, 'node_modules', 'dualpkg')
    const cjsDir = join(packageDir, 'dist', 'cjs')
    await mkdir(cjsDir, { recursive: true })
    await writeFile(
      join(packageDir, 'package.json'),
      JSON.stringify({ name: 'dualpkg', exports: { '.': './dist/cjs/index.js' } })
    )
    await writeFile(
      join(cjsDir, 'package.json'),
      JSON.stringify({ name: 'dualpkg', main: 'index.js' })
    )
    await writeFile(join(cjsDir, 'index.js'), 'module.exports = {}\n')
    // Resolve from a sibling consumer dir so the direct-nested fast path misses
    // but Node still finds the package one level up.
    const consumer = join(base, 'consumer')
    await mkdir(consumer, { recursive: true })

    expect(resolvePackageJsonPath('dualpkg', consumer)).toBe(join(packageDir, 'package.json'))
  })

  it('throws when the package cannot be resolved at all', async () => {
    const fromDir = join(root, 'missing')
    await mkdir(fromDir, { recursive: true })

    expect(() => resolvePackageJsonPath('orca-no-such-package-zzz', fromDir)).toThrow(
      /Could not resolve package orca-no-such-package-zzz/
    )
  })
})
