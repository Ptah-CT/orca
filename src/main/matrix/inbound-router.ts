import { getMatrixService } from './matrix-service'
import { parseInboundHandle } from './matrix-event-format'
import { paneKeyForHandle } from './session-handle-registry'
import { hasPendingAsk, resolveAsk } from './operator-ask-registry'
import type { InboundMatrixMessage } from './types'

// Routes inbound Matrix room messages to the addressed Orca agent session. The
// room is shared across sessions, so a message targets one by a leading
// `@<handle>` token (the handle Orca minted for that session, see
// session-handle-registry). Unaddressed chatter is ignored; an addressed but
// unknown/closed session replies loudly into the room (in-band, per project
// doctrine) so the sender isn't left guessing.

// Structural slice of OrcaRuntimeService — keeps this module free of the heavy
// runtime types and trivially testable. OrcaRuntimeService satisfies it.
export type RuntimeDelivery = {
  getAgentStatusTerminalHandleForPaneKey(paneKey: string): string | undefined
  sendTerminal(handle: string, action: { text?: string; enter?: boolean }): Promise<unknown>
}

// Subscribes to inbound Matrix messages and delivers them. Returns an
// unsubscribe function (wired at app startup once the runtime exists).
export function startMatrixInboundRouter(runtime: RuntimeDelivery): () => void {
  return getMatrixService().onInbound((message) => {
    void routeInbound(runtime, message)
  })
}

export async function routeInbound(
  runtime: RuntimeDelivery,
  message: InboundMatrixMessage
): Promise<void> {
  const { handle, rest } = parseInboundHandle(message.body)
  if (!handle) {
    return
  }
  const paneKey = paneKeyForHandle(handle)
  if (!paneKey) {
    // Why not lead with `@${handle}`: a reply starting with the handle token would
    // re-trigger the inbound parser, risking an error-message loop between relays.
    await replyLoud(message, `Handle "${handle}" is not a known Orca session.`)
    return
  }
  // Ask precedence: if the session's agent is blocked in orca_ask_operator, the
  // reply is the answer to that question — route it to the waiter, not the
  // terminal (the agent isn't reading the terminal while it blocks). An empty
  // reply is ignored so the ask keeps waiting for a real answer.
  if (hasPendingAsk(paneKey)) {
    const answer = rest.trim()
    if (!answer) {
      return
    }
    resolveAsk(paneKey, answer)
    return
  }
  const terminalHandle = runtime.getAgentStatusTerminalHandleForPaneKey(paneKey)
  if (!terminalHandle) {
    await replyLoud(message, `Handle "${handle}" is no longer an active Orca session.`)
    return
  }
  if (!rest.trim()) {
    return
  }
  try {
    await runtime.sendTerminal(terminalHandle, { text: rest, enter: true })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    await replyLoud(message, `Failed to deliver to @${handle}: ${detail}`)
  }
}

async function replyLoud(message: InboundMatrixMessage, body: string): Promise<void> {
  await getMatrixService().sendToRoom(body, { inReplyTo: message.eventId })
}
