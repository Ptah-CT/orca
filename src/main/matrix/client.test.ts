import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import type * as Os from 'os'
import { join } from 'path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboundMatrixMessage } from './types'

// ── Fake matrix-js-sdk client ────────────────────────────────────────────
// Captures listeners and calls so the test can drive timeline events and assert
// send/stop wiring without a real homeserver.
type TimelineListener = (...args: unknown[]) => void

type FakeEvent = {
  getRoomId: () => string | undefined
  getType: () => string
  getSender: () => string | undefined
  getId: () => string | undefined
  getTs: () => number
  isEncrypted: () => boolean
  isDecryptionFailure: () => boolean
  getContent: <T>() => T
}

let lastFakeClient: FakeClient | null = null
let createClientOpts: Record<string, unknown> | null = null
// When set, the next FakeClient.startClient() rejects with this error.
let nextStartError: Error | null = null

class FakeClient {
  opts: Record<string, unknown>
  timelineListeners: TimelineListener[] = []
  started = false
  stopped = false
  initRustCryptoArgs: unknown = undefined
  sendMessageMock = vi.fn(async (_roomId: string, _content: unknown) => ({
    event_id: '$sent:server'
  }))
  whoamiMock = vi.fn(async () => ({ user_id: '@orca:server' }))
  profileMock = vi.fn(async () => ({ displayname: 'Orca Relay' }))
  startShouldThrow: Error | null = null

  constructor(opts: Record<string, unknown>) {
    this.opts = opts
    if (nextStartError) {
      this.startShouldThrow = nextStartError
      nextStartError = null
    }
  }

  getUserId(): string {
    return this.opts.userId as string
  }

  on(_event: string, listener: TimelineListener): this {
    this.timelineListeners.push(listener)
    return this
  }

  removeAllListeners(): this {
    return this
  }

  async initRustCrypto(args: unknown): Promise<void> {
    this.initRustCryptoArgs = args
  }

  async startClient(): Promise<void> {
    if (this.startShouldThrow) {
      throw this.startShouldThrow
    }
    this.started = true
  }

  stopClient(): void {
    this.stopped = true
  }

  async sendMessage(roomId: string, content: unknown): Promise<{ event_id: string }> {
    return this.sendMessageMock(roomId, content)
  }

  async whoami(): Promise<{ user_id: string }> {
    return this.whoamiMock()
  }

  async getProfileInfo(): Promise<{ displayname?: string }> {
    return this.profileMock()
  }

  async decryptEventIfNeeded(): Promise<void> {}

  emitTimeline(event: FakeEvent, opts: { live?: boolean; removed?: boolean } = {}): void {
    const data = { liveEvent: opts.live ?? true }
    for (const listener of this.timelineListeners) {
      listener(event, undefined, false, opts.removed ?? false, data)
    }
  }
}

let tempHome = ''

function makeEvent(
  overrides: Partial<FakeEvent> & { content?: Record<string, unknown> }
): FakeEvent {
  const content = overrides.content ?? { msgtype: 'm.text', body: 'hello' }
  return {
    getRoomId: overrides.getRoomId ?? (() => '!room:server'),
    getType: overrides.getType ?? (() => 'm.room.message'),
    getSender: overrides.getSender ?? (() => '@someone:server'),
    getId: overrides.getId ?? (() => '$evt:server'),
    getTs: overrides.getTs ?? (() => 1000),
    isEncrypted: overrides.isEncrypted ?? (() => false),
    isDecryptionFailure: overrides.isDecryptionFailure ?? (() => false),
    getContent: <T>() => content as T
  }
}

async function loadClientModule() {
  vi.resetModules()
  createClientOpts = null
  lastFakeClient = null
  nextStartError = null
  vi.doMock('electron', () => ({
    net: { fetch: vi.fn() },
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (v: string) => Buffer.from(v),
      decryptString: (v: Buffer) => v.toString('utf-8')
    }
  }))
  vi.doMock('os', async () => {
    const actual = await vi.importActual<typeof Os>('os')
    return { ...actual, homedir: () => tempHome }
  })
  vi.doMock('matrix-js-sdk', () => ({
    createClient: (opts: Record<string, unknown>) => {
      createClientOpts = opts
      lastFakeClient = new FakeClient(opts)
      return lastFakeClient
    },
    RoomEvent: { Timeline: 'Room.timeline' },
    MatrixEventEvent: { Decrypted: 'Event.decrypted' },
    MsgType: { Text: 'm.text' },
    EventType: { RoomMessage: 'm.room.message' }
  }))
  return import('./client')
}

beforeEach(() => {
  tempHome = mkdtempSync(join(tmpdir(), 'orca-matrix-client-'))
  vi.restoreAllMocks()
})

const config = { homeserver: 'https://hs.server', userId: '@orca:server', roomId: '!room:server' }

describe('OrcaMatrixClient', () => {
  it('starts: createClient with token+deviceId, rust crypto, sync loop', async () => {
    const { OrcaMatrixClient } = await loadClientModule()
    const client = new OrcaMatrixClient(config, 'syt_token')
    await client.start(() => {})

    expect(createClientOpts).toMatchObject({
      baseUrl: 'https://hs.server',
      userId: '@orca:server',
      accessToken: 'syt_token'
    })
    expect(typeof (createClientOpts as Record<string, unknown>).deviceId).toBe('string')
    expect(lastFakeClient?.initRustCryptoArgs).toEqual({ useIndexedDB: false })
    expect(lastFakeClient?.started).toBe(true)
    expect(client.isRunning()).toBe(true)
  })

  it('reuses the persisted device id across restarts', async () => {
    const { OrcaMatrixClient } = await loadClientModule()
    const first = new OrcaMatrixClient(config, 'syt_token')
    await first.start(() => {})
    const firstDeviceId = (createClientOpts as Record<string, unknown>).deviceId
    await first.stop()

    const second = new OrcaMatrixClient(config, 'syt_token')
    await second.start(() => {})
    expect((createClientOpts as Record<string, unknown>).deviceId).toBe(firstDeviceId)
  })

  it('routes a live room message to onInbound', async () => {
    const { OrcaMatrixClient } = await loadClientModule()
    const received: InboundMatrixMessage[] = []
    const client = new OrcaMatrixClient(config, 'syt_token')
    await client.start((m) => received.push(m))

    lastFakeClient?.emitTimeline(makeEvent({ content: { msgtype: 'm.text', body: 'hi orca' } }))
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({
      eventId: '$evt:server',
      roomId: '!room:server',
      sender: '@someone:server',
      body: 'hi orca',
      ts: 1000
    })
  })

  it('extracts html and reply relation from inbound content', async () => {
    const { OrcaMatrixClient } = await loadClientModule()
    const received: InboundMatrixMessage[] = []
    const client = new OrcaMatrixClient(config, 'syt_token')
    await client.start((m) => received.push(m))

    lastFakeClient?.emitTimeline(
      makeEvent({
        content: {
          msgtype: 'm.text',
          body: 'reply body',
          format: 'org.matrix.custom.html',
          formatted_body: '<b>reply</b>',
          'm.relates_to': { 'm.in_reply_to': { event_id: '$parent:server' } }
        }
      })
    )
    expect(received[0]).toMatchObject({
      html: '<b>reply</b>',
      inReplyToEventId: '$parent:server'
    })
  })

  it('ignores own echoes, other rooms, non-live, and non-message events', async () => {
    const { OrcaMatrixClient } = await loadClientModule()
    const received: InboundMatrixMessage[] = []
    const client = new OrcaMatrixClient(config, 'syt_token')
    await client.start((m) => received.push(m))

    lastFakeClient?.emitTimeline(makeEvent({ getSender: () => '@orca:server' }))
    lastFakeClient?.emitTimeline(makeEvent({ getRoomId: () => '!other:server' }))
    lastFakeClient?.emitTimeline(makeEvent({}), { live: false })
    lastFakeClient?.emitTimeline(makeEvent({}), { removed: true })
    lastFakeClient?.emitTimeline(makeEvent({ getType: () => 'm.reaction' }))
    expect(received).toHaveLength(0)
  })

  it('skips encrypted events that fail to decrypt', async () => {
    const { OrcaMatrixClient } = await loadClientModule()
    const received: InboundMatrixMessage[] = []
    const client = new OrcaMatrixClient(config, 'syt_token')
    await client.start((m) => received.push(m))

    lastFakeClient?.emitTimeline(
      makeEvent({ isEncrypted: () => true, isDecryptionFailure: () => true })
    )
    // Allow the async decrypt path to settle.
    await new Promise((r) => setTimeout(r, 0))
    expect(received).toHaveLength(0)
  })

  it('sends a message and returns the event id', async () => {
    const { OrcaMatrixClient } = await loadClientModule()
    const client = new OrcaMatrixClient(config, 'syt_token')
    await client.start(() => {})

    const result = await client.sendMessage('body text', { html: '<i>x</i>', inReplyTo: '$p' })
    expect(result).toEqual({ ok: true, eventId: '$sent:server' })
    const [roomId, content] = lastFakeClient!.sendMessageMock.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>
    ]
    expect(roomId).toBe('!room:server')
    expect(content).toMatchObject({
      msgtype: 'm.text',
      body: 'body text',
      format: 'org.matrix.custom.html',
      formatted_body: '<i>x</i>',
      'm.relates_to': { 'm.in_reply_to': { event_id: '$p' } }
    })
  })

  it('returns a classified error when send fails', async () => {
    const { OrcaMatrixClient } = await loadClientModule()
    const client = new OrcaMatrixClient(config, 'syt_token')
    await client.start(() => {})
    lastFakeClient!.sendMessageMock.mockRejectedValueOnce(
      Object.assign(new Error('forbidden'), { errcode: 'M_FORBIDDEN' })
    )

    const result = await client.sendMessage('x')
    expect(result).toEqual({ ok: false, error: 'forbidden: forbidden' })
  })

  it('returns not-running error when sending before start', async () => {
    const { OrcaMatrixClient } = await loadClientModule()
    const client = new OrcaMatrixClient(config, 'syt_token')
    const result = await client.sendMessage('x')
    expect(result).toEqual({ ok: false, error: 'Matrix client is not running' })
  })

  it('resolves the viewer via whoami + profile', async () => {
    const { OrcaMatrixClient } = await loadClientModule()
    const client = new OrcaMatrixClient(config, 'syt_token')
    await client.start(() => {})
    const viewer = await client.getViewer()
    expect(viewer).toEqual({
      userId: '@orca:server',
      displayName: 'Orca Relay',
      homeserver: 'https://hs.server'
    })
  })

  it('throws a classified error and tears down when start fails', async () => {
    const { OrcaMatrixClient } = await loadClientModule()
    nextStartError = Object.assign(new Error('bad token'), { errcode: 'M_UNKNOWN_TOKEN' })
    const client = new OrcaMatrixClient(config, 'syt_token')

    await expect(client.start(() => {})).rejects.toThrow(/Matrix start failed \(auth\): bad token/)
    expect(client.isRunning()).toBe(false)
    expect(lastFakeClient?.stopped).toBe(true)
  })

  it('stops the client and clears running state', async () => {
    const { OrcaMatrixClient } = await loadClientModule()
    const client = new OrcaMatrixClient(config, 'syt_token')
    await client.start(() => {})
    await client.stop()
    expect(lastFakeClient?.stopped).toBe(true)
    expect(client.isRunning()).toBe(false)
  })
})
