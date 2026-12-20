import type { IncomingMessage } from '../types.js'
import type { PlatformAdapter } from './types.js'

const DEFAULT_API_BASE = 'https://discord.com/api/v10'
const GATEWAY_URL = 'wss://gateway.discord.gg'
// Intents: DirectMessages(4096). DM-only first version, so no privileged
// MessageContent intent is required (Discord closes the socket with 4014 if a
// privileged intent is requested without enabling it in the Developer Portal).
const INTENTS = 4096
const MAX_RATE_LIMIT_RETRIES = 3

export async function validateDiscordToken(
  token: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: boolean; username?: string; error?: string }> {
  try {
    const res = await fetchImpl(`${DEFAULT_API_BASE}/users/@me`, {
      method: 'GET',
      headers: { Authorization: `Bot ${token}` },
    })
    const json = (await res.json()) as { username?: string; message?: string }
    if (!res.ok) {
      return { ok: false, error: json?.message ?? `HTTP ${res.status}` }
    }
    return { ok: true, username: json?.username }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function splitDiscordText(text: string, limit = 1950): string[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  if (trimmed.length <= limit) return [trimmed]

  const chunks: string[] = []
  let remaining = trimmed
  while (remaining.length > limit) {
    let cut = remaining.lastIndexOf('\n', limit)
    if (cut < Math.floor(limit / 2)) cut = remaining.lastIndexOf(' ', limit)
    if (cut < Math.floor(limit / 4)) cut = limit
    chunks.push(remaining.slice(0, cut).trim())
    remaining = remaining.slice(cut).trim()
  }
  if (remaining) chunks.push(remaining)
  return chunks.filter(c => c.length > 0)
}

export function parseDiscordMessage(raw: unknown): IncomingMessage | null {
  if (!raw || typeof raw !== 'object') return null
  const msg = raw as {
    author?: { id: string; username?: string; bot?: boolean }
    content?: string
    channel_id?: string
    guild_id?: string
  }
  if (!msg.author || !msg.channel_id) return null
  if (msg.author.bot) return null
  // DM-only first version: guild messages carry guild_id and are ignored.
  if (msg.guild_id) return null

  const text = typeof msg.content === 'string' ? msg.content.trim() : ''
  if (!text) return null

  const displayName = msg.author.username || String(msg.author.id)

  return {
    platform: 'discord',
    userId: String(msg.author.id),
    chatId: String(msg.channel_id),
    username: msg.author.username,
    displayName,
    text,
    isGroup: false,
  }
}

export interface DiscordAdapterOptions {
  apiBaseUrl?: string
  fetchImpl?: typeof fetch
  onLog?: (message: string) => void
}

export class DiscordAdapter implements PlatformAdapter {
  readonly platform = 'discord'
  private token: string
  private ws: WebSocket | null = null
  private running = false
  private heartbeatInterval: ReturnType<typeof setInterval> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private sequence: number | null = null
  private apiBaseUrl: string
  private fetchImpl: typeof fetch
  private onLog?: (message: string) => void
  private reconnectAttempts = 0
  private stopResolver: (() => void) | null = null

  constructor(token: string, options: DiscordAdapterOptions = {}) {
    this.token = token
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE).replace(/\/$/, '')
    this.fetchImpl = options.fetchImpl ?? fetch
    this.onLog = options.onLog
  }

  private async restPost(path: string, body: Record<string, unknown>): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchImpl(`${this.apiBaseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bot ${this.token}`,
        },
        body: JSON.stringify(body),
      })
      const json = (await res.json().catch(() => null)) as
        | { message?: string; retry_after?: number }
        | null
      if (res.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES) {
        const waitMs = Math.max(0, (json?.retry_after ?? 1) * 1000)
        await new Promise(resolve => setTimeout(resolve, waitMs))
        continue
      }
      if (!res.ok) {
        throw new Error(json?.message ?? `Discord REST ${path} failed (HTTP ${res.status})`)
      }
      return json
    }
  }

  async start(
    onMessage: (message: IncomingMessage) => void | Promise<void>
  ): Promise<void> {
    if (this.running) return
    this.running = true
    this.reconnectAttempts = 0
    this.connect(onMessage)
    // Block until stop() is called, mirroring the long-polling adapters.
    await new Promise<void>(resolve => {
      this.stopResolver = resolve
    })
  }

  private connect(onMessage: (message: IncomingMessage) => void | Promise<void>): void {
    if (!this.running) return
    if (this.ws) {
      try {
        this.ws.close()
      } catch {
        // ignore close errors on a stale socket
      }
      this.ws = null
    }
    const gateway = `${GATEWAY_URL}?v=10&encoding=json`
    const ws = new WebSocket(gateway)
    this.ws = ws

    ws.onmessage = event => {
      if (!this.running || this.ws !== ws) return
      const data = typeof event.data === 'string' ? event.data : event.data.toString()
      this.handleGatewayMessage(data, onMessage)
    }

    ws.onerror = error => {
      this.onLog?.(
        `discord gateway error: ${error instanceof Error ? error.message : String(error)}`,
      )
    }

    ws.onclose = () => {
      if (this.ws === ws) this.ws = null
      if (this.running) {
        this.onLog?.('discord gateway disconnected, reconnecting...')
        this.scheduleReconnect(onMessage)
      }
    }
  }

  private handleGatewayMessage(
    data: string,
    onMessage: (message: IncomingMessage) => void | Promise<void>
  ): void {
    try {
      const payload = JSON.parse(data) as { op?: number; s?: number; t?: string; d?: unknown }
      if (typeof payload.s === 'number') this.sequence = payload.s

      switch (payload.op) {
        case 10: // Hello
          this.handleHello(payload.d as { heartbeat_interval?: number }, onMessage)
          break
        case 0: // Dispatch
          this.handleDispatch(payload.t, payload.d, onMessage)
          break
        case 1: // Heartbeat request
          this.sendHeartbeat()
          break
        case 7: // Reconnect
          this.scheduleReconnect(onMessage)
          break
        case 9: // Invalid session
          this.sequence = null
          this.scheduleReconnect(onMessage)
          break
        case 11: // Heartbeat ack
          break
        default:
          break
      }
    } catch (error) {
      this.onLog?.(
        `discord gateway parse error: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  private handleHello(
    hello: { heartbeat_interval?: number } | null,
    onMessage: (message: IncomingMessage) => void | Promise<void>
  ): void {
    if (!this.running) return
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval)
      this.heartbeatInterval = null
    }
    const interval = hello?.heartbeat_interval ?? 45000
    this.heartbeatInterval = setInterval(() => {
      if (!this.running) return
      this.sendHeartbeat()
    }, interval)
    this.sendIdentify()
  }

  private sendIdentify(): void {
    if (!this.ws || this.ws.readyState !== 1) return
    const payload = {
      op: 2,
      d: {
        token: this.token,
        intents: INTENTS,
        properties: {
          $os: process.platform,
          $browser: 'freebuff',
          $device: '',
        },
      },
    }
    this.ws.send(JSON.stringify(payload))
  }

  private sendHeartbeat(): void {
    if (!this.ws || this.ws.readyState !== 1) return
    this.ws.send(JSON.stringify({ op: 1, d: this.sequence }))
  }

  private handleDispatch(
    type: string | undefined,
    data: unknown,
    onMessage: (message: IncomingMessage) => void | Promise<void>
  ): void {
    if (type === 'READY') {
      this.reconnectAttempts = 0
      this.onLog?.('discord gateway ready')
    } else if (type === 'MESSAGE_CREATE') {
      const incoming = parseDiscordMessage(data)
      if (incoming) {
        void Promise.resolve(onMessage(incoming)).catch(error => {
          this.onLog?.(
            `message handler error: ${error instanceof Error ? error.message : String(error)}`,
          )
        })
      }
    }
  }

  private scheduleReconnect(onMessage: (message: IncomingMessage) => void | Promise<void>): void {
    if (!this.running) return
    if (this.reconnectTimer) return
    this.reconnectAttempts++
    const delay = Math.min(1000 * 2 ** Math.min(this.reconnectAttempts, 5), 30_000)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (!this.running) return
      this.connect(onMessage)
    }, delay)
  }

  async stop(): Promise<void> {
    this.running = false
    if (this.stopResolver) {
      const resolve = this.stopResolver
      this.stopResolver = null
      resolve()
    }
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval)
      this.heartbeatInterval = null
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      const ws = this.ws
      this.ws = null
      try {
        ws.close()
      } catch {
        // ignore close errors
      }
    }
  }

  async sendMessage(chatId: string, text: string): Promise<void> {
    const chunks = splitDiscordText(text)
    for (const chunk of chunks) {
      await this.restPost(`/channels/${chatId}/messages`, {
        content: chunk,
        // Never let agent output ping @everyone/@here, roles, or users.
        allowed_mentions: { parse: [] },
      })
    }
  }

  async sendToUser(userId: string, text: string): Promise<void> {
    // Create DM channel
    const channel = (await this.restPost('/users/@me/channels', {
      recipient_id: userId,
    })) as { id: string }
    await this.sendMessage(channel.id, text)
  }
}
