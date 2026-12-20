import type { IncomingMessage } from '../types.js'
import type { PlatformAdapter } from './types.js'

const SLACK_MAX_TEXT = 3900

export async function validateSlackToken(
  botToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; username?: string; error?: string }> {
  // Slack tokens are validated by calling auth.test via the Web API.
  try {
    const res = await fetchImpl('https://slack.com/api/auth.test', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Bearer ${botToken}`,
      },
    })
    const json = (await res.json()) as {
      ok?: boolean
      user?: string
      error?: string
    }
    if (!json.ok) {
      return { ok: false, error: json.error ?? `HTTP ${res.status}` }
    }
    return { ok: true, username: json.user }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function splitSlackText(text: string, limit = SLACK_MAX_TEXT): string[] {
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

function parseSlackMessage(raw: unknown): IncomingMessage | null {
  if (!raw || typeof raw !== 'object') return null
  const ev = raw as {
    type?: string
    subtype?: string
    bot_id?: string
    user?: string
    text?: string
    ts?: string
    channel?: string
    channel_type?: string
  }
  if (!ev.user || !ev.channel || !ev.ts) return null
  if (ev.bot_id) return null
  if (ev.subtype && ev.subtype !== 'file_share' && ev.subtype !== 'thread_broadcast') return null

  const text = (ev.text ?? '').trim()
  if (!text) return null

  const isDm = ev.channel_type === 'im'
  return {
    platform: 'slack',
    userId: String(ev.user),
    chatId: String(ev.channel),
    username: undefined,
    displayName: String(ev.user),
    text,
    isGroup: !isDm,
  }
}

export interface SlackAdapterOptions {
  onLog?: (message: string) => void
}

export class SlackAdapter implements PlatformAdapter {
  readonly platform = 'slack'
  private botToken: string
  private appToken: string
  private app: any = null
  private running = false
  private onLog?: (message: string) => void
  private botUserId: string | null = null
  private stopResolver: (() => void) | null = null

  constructor(botToken: string, appToken: string, options: SlackAdapterOptions = {}) {
    if (!botToken) throw new Error('Slack bot token is required')
    this.botToken = botToken
    this.appToken = appToken
    this.onLog = options.onLog
  }

  async start(onMessage: (message: IncomingMessage) => void | Promise<void>): Promise<void> {
    if (this.running) return
    if (!this.appToken) {
      throw new Error('Slack app token is required')
    }
    this.running = true
    try {
      const { App } = await import('@slack/bolt')
      const app = new App({
        token: this.botToken,
        appToken: this.appToken,
        socketMode: true,
      })
      this.app = app

      app.event('message', async ({ event }: { event: any }) => {
        const incoming = parseSlackMessage(event)
        if (incoming) {
          try {
            await onMessage(incoming)
          } catch (error) {
            this.onLog?.(
              `message handler error: ${error instanceof Error ? error.message : String(error)}`,
            )
          }
        }
      })

      app.event('app_mention', async ({ event }: { event: any }) => {
        const incoming = parseSlackMessage({ ...event, channel_type: event.channel_type ?? 'channel' })
        if (incoming) {
          try {
            await onMessage(incoming)
          } catch (error) {
            this.onLog?.(
              `message handler error: ${error instanceof Error ? error.message : String(error)}`,
            )
          }
        }
      })

      await app.start()
      this.onLog?.('slack socket mode started')

      try {
        const auth = await app.client.auth.test({ token: this.botToken })
        this.botUserId = (auth as { user_id?: string }).user_id ?? null
      } catch (error) {
        this.onLog?.(`slack auth.test failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    } catch (error) {
      this.running = false
      this.app = null
      throw error
    }

    await new Promise<void>(resolve => {
      this.stopResolver = resolve
    })
  }

  async stop(): Promise<void> {
    this.running = false
    if (this.stopResolver) {
      const resolve = this.stopResolver
      this.stopResolver = null
      resolve()
    }
    if (this.app) {
      const app = this.app
      this.app = null
      try {
        await app.stop()
      } catch (error) {
        this.onLog?.(`slack stop error: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  async sendMessage(chatId: string, text: string): Promise<void> {
    if (!this.app) throw new Error('Slack adapter is not started')
    const chunks = splitSlackText(text)
    for (const chunk of chunks) {
      await this.app.client.chat.postMessage({
        token: this.botToken,
        channel: chatId,
        text: chunk,
      })
    }
  }

  async sendToUser(userId: string, text: string): Promise<void> {
    if (!this.app) throw new Error('Slack adapter is not started')
    // Open a DM channel
    const res = await this.app.client.conversations.open({
      token: this.botToken,
      users: userId,
    })
    const channelId = (res as { channel?: { id?: string } }).channel?.id
    if (!channelId) throw new Error('Could not open Slack DM channel')
    await this.sendMessage(channelId, text)
  }
}
