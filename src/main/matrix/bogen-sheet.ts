// Strips the trailing "Bogen" provenance sheet that charizard-class entities
// inscribe onto their outbound Matrix messages, and derives a compact badge from
// it. A Bogen is the canonical on-the-wire signature record carried INLINE as a
// trailing `<text>\n[BOGEN]<base64-json>[/BOGEN]` sheet (hermes messages are
// string-only, so there is no metadata channel). Left intact, the base64 wall is
// pure noise to the receiving agent — the sender's doctrine is explicit that
// "Strip ist IMMER Clientaufgabe": the receiving CLIENT drops the raw sheet and
// surfaces provenance as a badge. Orca is now that client.
//
// SCOPE (issue #6, variant A): presence-based provenance only. We read the
// signer identity embedded in the sheet and show it; we do NOT cryptographically
// verify the ML-DSA-87 signature here (that needs a PQC dependency — deferred to
// a follow-up). The badge therefore states who signed, never asserts a verified
// checkmark it cannot re-derive.

const SHEET_OPEN = '[BOGEN]'
const SHEET_CLOSE = '[/BOGEN]'
// The durable re-verifiable form a verified inbound is persisted as. Distinct
// marker from the live sheet: the char after `BOGEN` is `-` not `]`, so the two
// never collide under a reverse search (matches the sender's wire format).
const REF_OPEN = '[BOGEN-REF]'
const REF_CLOSE = '[/BOGEN-REF]'

// Base64 payload of the LAST `<open>...<close>` block, or null if no complete
// block is present. Payloads are base64 (no brackets), so content that happens to
// contain literal markers cannot collide. `fromIndex` is offset so the open
// marker must end at or before the close marker's start (faithful to the sender's
// `rfind(open, 0, end)`).
function payloadBetweenLast(text: string, open: string, close: string): string | null {
  const end = text.lastIndexOf(close)
  if (end === -1) {
    return null
  }
  const start = text.lastIndexOf(open, end - open.length)
  if (start === -1) {
    return null
  }
  return text.slice(start + open.length, end)
}

// Removes the LAST `<open>...<close>` block plus the single separator newline the
// sender places before it, leaving the clean utterance. No-op when no complete
// block is present.
function stripLastBlock(text: string, open: string, close: string): string {
  const end = text.lastIndexOf(close)
  if (end === -1) {
    return text
  }
  const start = text.lastIndexOf(open, end - open.length)
  if (start === -1) {
    return text
  }
  let head = text.slice(0, start)
  const tail = text.slice(end + close.length)
  if (head.endsWith('\n')) {
    head = head.slice(0, -1)
  }
  return head + tail
}

// Removes ALL trailing Bogen sheets and refs. A sender (or a model mimicking the
// wire format) can stack several; each pass strips one sheet and one ref. The
// text strictly shrinks every pass until no block remains, so the loop stops at
// the first stable — fully clean — state. Non-string input passes through (this
// runs on the display/delivery path and must never throw).
export function stripBogenArtifacts(text: string): string {
  if (typeof text !== 'string') {
    return text
  }
  let prev: string | null = null
  let cur = text
  while (cur !== prev) {
    prev = cur
    cur = stripLastBlock(stripLastBlock(cur, SHEET_OPEN, SHEET_CLOSE), REF_OPEN, REF_CLOSE)
  }
  return cur
}

// Decodes the LAST block's base64-JSON envelope to a plain object, or null when
// absent/undecodable. Best-effort: a markers-present-but-undecodable sheet just
// yields no badge (the strip above still cleaned the text). This is NOT a
// security boundary — variant A reads the self-asserted signer, it does not
// validate the signature.
function decodeEnvelope(
  text: string,
  open: string,
  close: string
): Record<string, unknown> | null {
  const payload = payloadBetweenLast(text, open, close)
  if (payload === null) {
    return null
  }
  try {
    const json = Buffer.from(payload, 'base64').toString('utf-8')
    const obj: unknown = JSON.parse(json)
    return obj !== null && typeof obj === 'object' ? (obj as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value ? value : undefined
}

// Compact, honest provenance badge from a decoded envelope, or null when the
// envelope names no signer (a sheet with no `signer_entity_id` is integrity-
// broken — show nothing rather than a misleading badge). No checkmark: variant A
// does not verify the signature, so the badge only states who claims to have
// signed and with which algorithm.
function bogenBadge(envelope: Record<string, unknown>): string | null {
  const signer = readString(envelope, 'signer_entity_id')
  if (!signer) {
    return null
  }
  const algorithm = readString(envelope, 'algorithm')
  return algorithm
    ? `[bogen · signed-by:${signer} · ${algorithm}]`
    : `[bogen · signed-by:${signer}]`
}

export type StrippedBogen = { text: string; badge: string | null }

// Single entry point for the inbound router: strip every Bogen artifact from the
// raw body and derive a badge from its provenance. Prefers the live `[BOGEN]`
// sheet (what egress inscribes on the wire); falls back to a persisted
// `[BOGEN-REF]` so a forwarded/re-wrapped message still surfaces its signer.
export function stripInboundBogen(body: string): StrippedBogen {
  const envelope =
    decodeEnvelope(body, SHEET_OPEN, SHEET_CLOSE) ?? decodeEnvelope(body, REF_OPEN, REF_CLOSE)
  return {
    text: stripBogenArtifacts(body),
    badge: envelope ? bogenBadge(envelope) : null
  }
}

// Appends the badge to the delivered text, replacing the stripped sheet in place
// (the issue asks to "replace the Bogen with a badge"). When the message was only
// a sheet with no content, the badge stands alone rather than after a blank line.
export function appendBogenBadge(text: string, badge: string | null): string {
  if (!badge) {
    return text
  }
  if (!text) {
    return badge
  }
  return `${text}\n${badge}`
}
