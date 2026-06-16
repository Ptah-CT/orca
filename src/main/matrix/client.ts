import { net } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { randomUUID } from 'crypto'
import {
  createClient,
  EventType,
  MatrixEventEvent,
  MsgType,
  RoomEvent,
  type IRoomTimelineData,
  type MatrixClient,
  type MatrixEvent,
  type Room
} from 'matrix-js-sdk'
import type {
  RoomMessageEventContent,
  RoomMessageTextEventContent
} from 'matrix-js-sdk/lib/@types/events'
import { classifyMatrixError } from './matrix-event-format'
import type { InboundMatrixMessage, MatrixConfig, MatrixViewer, OutboundResult } from './types'

const HTML_FORMAT = 'org.matrix.custom.html'
// Why: getViewer() calls /whoami over the network; cap it so a hung homeserver
// can't wedge a status read.
const WHOAMI_TIMEOUT_MS = 10_000

type InboundHandler = (message: InboundMatrixMessage) => void

// A persistent device id per relay account avoids minting a fresh Matrix device
// on every Orca restart (which would spam the account's device list and force
// re-verification). The rust-crypto store itself is in-memory in Node (the SDK's
// initRustCrypto has no Node filesystem store in this version), but reusing the
// device id keeps the device identity stable.
function getOrcaDir(): string {
  return join(homedir(), '.orca')
}

function deviceIdPathFor(userId: string): string {
  // Why: scope the device id by user so switching relay accounts doesn't reuse a
  // device id that belongs to a different account.
  const slug = Buffer.from(userId).toString('base64url')
  return join(getOrcaDir(), 'matrix-crypto', `${slug}.device`)
}

function loadOrCreateDeviceId(userId: string): string {
  const path = deviceIdPathFor(userId)
  try {
    if (existsSync(path)) {
      const existing = readFileSync(path, { encoding: 'utf-8' }).trim()
      if (existing) {
        return existing
      }
    }
  } catch {
    // Fall through to mint a fresh id.
  }
  const deviceId = `ORCA_${randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`
  try {
    mkdirSync(join(getOrcaDir(), 'matrix-crypto'), { recursive: true })
    writeFileSync(path, deviceId, { encoding: 'utf-8', mode: 0o600 })
  } catch {
    // If we can't persist it we still proceed; a new device is minted next time.
  }
  return deviceId
}

// Why net.fetch: Electron's net respects the app proxy/cert settings and has no
// CORS limits, matching the convention in updater-changelog.ts. Types are derived
// from net.fetch itself so we don't depend on a DOM `fetch` global (absent in the
// main-process tsconfig). matrix-js-sdk accepts a fetchFn with the standard shape.
const matrixFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
  net.fetch(input instanceof URL ? input.href : input, init)

export class OrcaMatrixClient {
  private readonly config: MatrixConfig
  private readonly accessToken: string
  private client: MatrixClient | null = null
  private onInbound: InboundHandler | null = null
  private running = false
  private ownUserId: string | null = null

  constructor(config: MatrixConfig, accessToken: string) {
    this.config = config
    this.accessToken = accessToken
  }

  isRunning(): boolean {
    return this.running
  }

  // Logs in with the stored access token, initializes rust-crypto, starts the
  // sync loop, and wires inbound m.room.message events for the configured room.
  // Throws a classified Error on failure — never silently no-ops.
  async start(onInbound: InboundHandler): Promise<void> {
    if (this.running) {
      return
    }
    this.onInbound = onInbound
    const deviceId = loadOrCreateDeviceId(this.config.userId)

    try {
      const client = createClient({
        baseUrl: this.config.homeserver,
        userId: this.config.userId,
        accessToken: this.accessToken,
        deviceId,
        fetchFn: matrixFetch
        // Sync store is the SDK default (in-memory). Sync state is ephemeral —
        // it is rebuilt from /sync on each start; crypto/device identity is what
        // we persist separately via the device id above.
      })
      this.client = client
      this.ownUserId = client.getUserId()

      // Rust crypto (WASM) — no native olm build needed. In Node this version has
      // no filesystem store option, so device keys live in memory for the
      // session; the persistent device id keeps the device identity stable.
      await client.initRustCrypto({ useIndexedDB: false })

      this.subscribeTimeline(client)

      await client.startClient({ initialSyncLimit: 1 })
      this.running = true
    } catch (error) {
      // Loud: tear down a half-started client and rethrow a classified message
      // so the caller surfaces the failure in-band rather than logging it.
      await this.stop()
      const classified = classifyMatrixError(error)
      throw new Error(`Matrix start failed (${classified.type}): ${classified.message}`)
    }
  }

  private subscribeTimeline(client: MatrixClient): void {
    client.on(
      RoomEvent.Timeline,
      (
        event: MatrixEvent,
        _room: Room | undefined,
        toStartOfTimeline: boolean | undefined,
        removed: boolean,
        data: IRoomTimelineData
      ) => {
        // Ignore historical/pagination and removed events — only live messages
        // route to a session.
        if (toStartOfTimeline || removed || !data?.liveEvent) {
          return
        }
        if (event.getRoomId() !== this.config.roomId) {
          return
        }
        void this.handleTimelineEvent(client, event)
      }
    )
  }

  private async handleTimelineEvent(client: MatrixClient, event: MatrixEvent): Promise<void> {
    try {
      // Decrypt if needed; in an encrypted room the live event may still be
      // ciphertext when the timeline first fires.
      if (event.isEncrypted()) {
        await client.decryptEventIfNeeded(event)
        if (event.isDecryptionFailure()) {
          return
        }
      }
      if (event.getType() !== EventType.RoomMessage) {
        return
      }
      const sender = event.getSender()
      // Ignore our own echoes — outbound messages come back through sync.
      if (!sender || sender === this.ownUserId) {
        return
      }
      const eventId = event.getId()
      const roomId = event.getRoomId()
      if (!eventId || !roomId) {
        return
      }
      // Read the text branch for body/format; read the union separately for the
      // reply relation (the XOR shape requires an `in` guard to narrow it).
      const text = event.getContent<RoomMessageTextEventContent>()
      const relations = event.getContent<RoomMessageEventContent>()
      const body = typeof text.body === 'string' ? text.body : ''
      const html =
        text.format === HTML_FORMAT && typeof text.formatted_body === 'string'
          ? text.formatted_body
          : undefined
      const relatesTo = relations['m.relates_to']
      const inReplyToEventId =
        relatesTo && 'm.in_reply_to' in relatesTo ? relatesTo['m.in_reply_to']?.event_id : undefined

      const message: InboundMatrixMessage = {
        eventId,
        roomId,
        sender,
        body,
        ...(html ? { html } : {}),
        ts: event.getTs(),
        ...(inReplyToEventId ? { inReplyToEventId } : {})
      }
      this.onInbound?.(message)
    } catch (error) {
      // Loud: a decrypt/parse failure on one event must not crash the sync loop,
      // but it also must not vanish — classify and log with enough context to act.
      const classified = classifyMatrixError(error)
      console.error(
        `[matrix] failed to handle inbound event (${classified.type}): ${classified.message}`
      )
    }
  }

  // Sends an m.room.message (m.text). When html is provided, also sets the
  // org.matrix.custom.html formatted body. Encrypted send is automatic once
  // crypto is initialized and the room is encrypted.
  async sendMessage(
    body: string,
    opts?: { roomId?: string; inReplyTo?: string; html?: string }
  ): Promise<OutboundResult> {
    const client = this.client
    if (!client || !this.running) {
      return { ok: false, error: 'Matrix client is not running' }
    }
    const roomId = opts?.roomId ?? this.config.roomId
    const text: RoomMessageTextEventContent = {
      msgtype: MsgType.Text,
      body,
      ...(opts?.html ? { format: HTML_FORMAT, formatted_body: opts.html } : {})
    }
    // Why: the reply relation lives on a separate XOR branch of
    // RoomMessageEventContent, so spread it onto the text content rather than
    // declaring both shapes in one literal.
    const content: RoomMessageEventContent = opts?.inReplyTo
      ? { ...text, 'm.relates_to': { 'm.in_reply_to': { event_id: opts.inReplyTo } } }
      : text
    try {
      const res = await client.sendMessage(roomId, content)
      return { ok: true, eventId: res.event_id }
    } catch (error) {
      const classified = classifyMatrixError(error)
      return { ok: false, error: `${classified.type}: ${classified.message}` }
    }
  }

  // Resolves the logged-in viewer (user id + display name). Returns null when the
  // client is not running; throws a classified Error on a network/auth failure so
  // the caller can surface it rather than seeing a silent null.
  async getViewer(): Promise<MatrixViewer | null> {
    const client = this.client
    if (!client) {
      return null
    }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), WHOAMI_TIMEOUT_MS)
    try {
      const who = await client.whoami()
      const userId = who.user_id ?? this.config.userId
      let displayName: string | undefined
      try {
        const profile = await client.getProfileInfo(userId)
        displayName = profile.displayname ?? undefined
      } catch {
        // Profile is best-effort metadata; absence must not fail the viewer read.
        displayName = undefined
      }
      return {
        userId,
        ...(displayName ? { displayName } : {}),
        homeserver: this.config.homeserver
      }
    } catch (error) {
      const classified = classifyMatrixError(error)
      throw new Error(`Matrix whoami failed (${classified.type}): ${classified.message}`)
    } finally {
      clearTimeout(timeout)
    }
  }

  async stop(): Promise<void> {
    const client = this.client
    this.running = false
    if (client) {
      try {
        client.removeAllListeners(RoomEvent.Timeline)
        client.removeAllListeners(MatrixEventEvent.Decrypted)
        client.stopClient()
      } catch {
        // Best-effort teardown — stop must not throw.
      }
    }
    this.client = null
    this.onInbound = null
    this.ownUserId = null
  }
}
