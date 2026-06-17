import { getMatrixService } from './matrix-service'
import { formatHandlePrefix } from './matrix-event-format'
import { handleForPaneKey } from './session-handle-registry'
import { recordOutboundMessage } from './outbound-message-session-registry'

// Forwards Orca agent-status transitions into the shared Matrix room, tagged with
// the session handle. Opt-in: the master switch gates everything; the granular
// flags split routine status (working/waiting/done) from attention signals
// (blocked / interrupted), so a user can subscribe to "needs me" without the
// chatter. Dedupe per session means only state CHANGES are sent, not every tick.

export type MatrixForwardSettings = {
  matrixForwardSystemMessages?: boolean
  matrixForwardAgentStatus?: boolean
  matrixForwardErrors?: boolean
}

export type AgentStatusForwardEvent = {
  paneKey: string
  payload: {
    state: 'working' | 'blocked' | 'waiting' | 'done'
    agentType?: string
    toolName?: string
    interrupted?: boolean
  }
}

const lastForwardedState = new Map<string, string>()

// `blocked` (waiting on the user) and an interrupted end are the "needs
// attention" signals; everything else is routine status.
function isAttention(payload: AgentStatusForwardEvent['payload']): boolean {
  return payload.state === 'blocked' || payload.interrupted === true
}

function describeStatus(payload: AgentStatusForwardEvent['payload']): string {
  const agent = payload.agentType ? `${payload.agentType} ` : ''
  switch (payload.state) {
    case 'working':
      return `${agent}is working${payload.toolName ? ` (${payload.toolName})` : ''}`
    case 'waiting':
      return `${agent}is waiting`
    case 'blocked':
      return `${agent}needs input`
    case 'done':
      return payload.interrupted ? `${agent}was interrupted` : `${agent}finished`
  }
}

export function forwardAgentStatusToMatrix(
  settings: MatrixForwardSettings,
  event: AgentStatusForwardEvent
): void {
  if (!settings.matrixForwardSystemMessages) {
    return
  }
  const wanted = isAttention(event.payload)
    ? settings.matrixForwardErrors === true
    : settings.matrixForwardAgentStatus === true
  if (!wanted) {
    return
  }
  // Dedupe on the raw state so a session that stays "working" across many tool
  // calls only announces the transition once.
  if (lastForwardedState.get(event.paneKey) === event.payload.state) {
    return
  }
  lastForwardedState.set(event.paneKey, event.payload.state)

  const handle = handleForPaneKey(event.paneKey)
  const body = formatHandlePrefix(handle, describeStatus(event.payload))
  // Fire-and-forget so a forward never blocks the status pipeline — but loud on
  // failure: swallowing the send result hides real breakage (a send failing, or
  // the client not running). Log it so it surfaces in the readable main-process
  // output instead of vanishing.
  void getMatrixService()
    .sendToRoom(body)
    .then((result) => {
      if (!result.ok) {
        console.warn(`[matrix] system-message forward failed: ${result.error}`)
        return
      }
      // Remember which session this status message belongs to so an operator
      // reply to it routes straight back to that session (no @handle needed).
      recordOutboundMessage(result.eventId, event.paneKey)
    })
    .catch((error) => {
      console.warn(`[matrix] system-message forward threw: ${String(error)}`)
    })
}

// Testing seam: clears the per-session dedupe memory.
export function resetForwarderStateForTests(): void {
  lastForwardedState.clear()
}
