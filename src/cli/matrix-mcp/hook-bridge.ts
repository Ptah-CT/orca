// Bridges the stdio MCP server (spawned by the coding agent) back into Orca's
// main process. The MCP child inherits the agent's env — which the pty spawn
// path injected with ORCA_PANE_KEY plus the agent-hooks loopback coordinates
// (ORCA_AGENT_HOOK_PORT / ORCA_AGENT_HOOK_TOKEN). So the bridge self-scopes:
// no per-session config, just read env and call the loopback hook server.

const HOOK_TOKEN_HEADER = 'x-orca-agent-hook-token'
// Why: loopback calls to the same machine are sub-millisecond; a short ceiling
// keeps a wedged main process from hanging the agent's tool call indefinitely.
const HOOK_REQUEST_TIMEOUT_MS = 5_000

export type OrcaSessionEnv = {
  paneKey: string
  hookPort: string
  hookToken: string
}

export type SendResult = { ok: true; handle: string } | { ok: false; error: string }

export type SessionInfo = {
  handle: string | null
  roomId: string | null
  enabled: boolean
}

// Resolves the inherited Orca session coordinates, or a clear "not in an Orca
// session" error. Loud (returned to the agent), never silent — a missing pane
// key or hook env means the tool was invoked outside an Orca session.
export function resolveSessionEnv(
  env: NodeJS.ProcessEnv = process.env
): { ok: true; env: OrcaSessionEnv } | { ok: false; error: string } {
  const paneKey = env.ORCA_PANE_KEY?.trim()
  const hookPort = env.ORCA_AGENT_HOOK_PORT?.trim()
  const hookToken = env.ORCA_AGENT_HOOK_TOKEN?.trim()
  if (!paneKey || !hookPort || !hookToken) {
    return {
      ok: false,
      error:
        'Not in an Orca session: ORCA_PANE_KEY / ORCA_AGENT_HOOK_PORT / ' +
        'ORCA_AGENT_HOOK_TOKEN are not set. This tool only works inside an Orca session.'
    }
  }
  return { ok: true, env: { paneKey, hookPort, hookToken } }
}

function hookUrl(session: OrcaSessionEnv, path: string): string {
  return `http://127.0.0.1:${session.hookPort}${path}`
}

async function fetchHook(
  session: OrcaSessionEnv,
  path: string,
  init: { method: 'GET' | 'POST'; body?: string }
): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), HOOK_REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(hookUrl(session, path), {
      method: init.method,
      headers: {
        [HOOK_TOKEN_HEADER]: session.hookToken,
        ...(init.body ? { 'content-type': 'application/json' } : {})
      },
      ...(init.body ? { body: init.body } : {}),
      signal: controller.signal
    })
    if (!response.ok) {
      throw new Error(`Orca hook server returned ${response.status}`)
    }
    return (await response.json()) as unknown
  } finally {
    clearTimeout(timer)
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'AbortError') {
      return 'Timed out contacting the Orca hook server.'
    }
    return error.message
  }
  return String(error)
}

// POSTs the message to the Orca hook server, which tags it with this session's
// handle and relays it to the operator's Matrix room.
export async function sendMatrixMessage(
  session: OrcaSessionEnv,
  message: string
): Promise<SendResult> {
  try {
    const result = await fetchHook(session, '/matrix/send', {
      method: 'POST',
      body: JSON.stringify({ paneKey: session.paneKey, message })
    })
    const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : {}
    if (record.ok === true && typeof record.handle === 'string') {
      return { ok: true, handle: record.handle }
    }
    const error = typeof record.error === 'string' ? record.error : 'Failed to send Matrix message.'
    return { ok: false, error }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

// Fetches this session's Matrix handle, the target room id, and whether the
// adapter is enabled so the agent can tell the operator how to reply.
export async function fetchSessionInfo(
  session: OrcaSessionEnv
): Promise<{ ok: true; info: SessionInfo } | { ok: false; error: string }> {
  try {
    const query = `?paneKey=${encodeURIComponent(session.paneKey)}`
    const result = await fetchHook(session, `/matrix/session-info${query}`, { method: 'GET' })
    const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : {}
    return {
      ok: true,
      info: {
        handle: typeof record.handle === 'string' ? record.handle : null,
        roomId: typeof record.roomId === 'string' ? record.roomId : null,
        enabled: record.enabled === true
      }
    }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}
