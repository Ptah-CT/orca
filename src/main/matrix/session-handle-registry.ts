import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { createHash } from 'crypto'

// Maps each Orca agent session (its stable ORCA_PANE_KEY) to a short, addressable
// handle used in the shared Matrix room: outbound messages are prefixed
// `[orca <handle>]` and inbound messages target a session via `@<handle>`. The
// mapping is bijective and persisted so a handle stays stable across restarts
// (the pane key itself is restored with the workspace session).

const MIN_HANDLE_LENGTH = 4
// Base36 of a sha256 digest yields [0-9a-z], a subset of the inbound handle
// charset ([A-Za-z0-9_-]); lowercase keeps matching case-insensitive and simple.
const HANDLE_BASE = 36

type RegistryFile = {
  byPaneKey: Record<string, string>
  byHandle: Record<string, string>
}

function getOrcaDir(): string {
  return join(homedir(), '.orca')
}

function registryPath(): string {
  return join(getOrcaDir(), 'matrix-handles.json')
}

function emptyRegistry(): RegistryFile {
  return { byPaneKey: {}, byHandle: {} }
}

function loadRegistry(): RegistryFile {
  try {
    if (!existsSync(registryPath())) {
      return emptyRegistry()
    }
    const parsed = JSON.parse(readFileSync(registryPath(), { encoding: 'utf-8' })) as unknown
    if (
      parsed &&
      typeof parsed === 'object' &&
      'byPaneKey' in parsed &&
      'byHandle' in parsed &&
      typeof (parsed as RegistryFile).byPaneKey === 'object' &&
      typeof (parsed as RegistryFile).byHandle === 'object'
    ) {
      return parsed as RegistryFile
    }
  } catch {
    // A corrupt registry is non-fatal: fall back to empty and re-mint handles.
  }
  return emptyRegistry()
}

function saveRegistry(registry: RegistryFile): void {
  mkdirSync(getOrcaDir(), { recursive: true })
  writeFileSync(registryPath(), JSON.stringify(registry), { encoding: 'utf-8', mode: 0o600 })
}

// Deterministic candidate so the same pane key tends to mint the same handle even
// on a fresh registry; collisions extend the slice until unique.
function candidateHandle(paneKey: string, length: number): string {
  const digest = createHash('sha256').update(paneKey).digest()
  const slug = BigInt(`0x${digest.toString('hex')}`).toString(HANDLE_BASE)
  return slug.slice(0, length)
}

// Returns the handle for a pane key, minting and persisting one on first use.
export function handleForPaneKey(paneKey: string): string {
  const registry = loadRegistry()
  const existing = registry.byPaneKey[paneKey]
  if (existing) {
    return existing
  }

  let length = MIN_HANDLE_LENGTH
  let handle = candidateHandle(paneKey, length)
  while (registry.byHandle[handle] && registry.byHandle[handle] !== paneKey) {
    length += 1
    handle = candidateHandle(paneKey, length)
  }

  registry.byPaneKey[paneKey] = handle
  registry.byHandle[handle] = paneKey
  saveRegistry(registry)
  return handle
}

// Resolves an inbound handle back to its pane key, or null if unknown.
export function paneKeyForHandle(handle: string): string | null {
  const normalized = handle.toLowerCase()
  const registry = loadRegistry()
  return registry.byHandle[normalized] ?? null
}
