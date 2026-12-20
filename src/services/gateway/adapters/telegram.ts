import type { IncomingMessage } from '../types.js'
import type { PlatformAdapter } from './types.js'
import { markdownToTelegramHtml } from '../telegramFormat.js'

const DEFAULT_API_BASE = 'https://api.telegram.org'
const TELEGRAM_MESSAGE_LIMIT = 4000
const POLL_TIMEOUT_SECONDS = 25
const POLL_RETRY_BASE_MS = 1_000
const POLL_RETRY_MAX_MS = 30_000

type FetchLike = typeof fetch

interface TelegramUser {
  id: number
  is_bot?: boolean
  first_name?: string
  last_name?: string
  username?: string
}

interface TelegramChat {
  id: number
  type?: string
  title?: string
}

interface TelegramMessage {
  message_id?: number
  from?: TelegramUser
  chat?: TelegramChat
  text?: string
}

interface TelegramUpdate {
  update_id?: number
  message?: TelegramMessage
  edited_message?: TelegramMessage
}

interface TelegramApiResponse<T> {
  ok?: boolean
  result?: T
  description?: string
}

export interface TelegramAdapterOptions {
  apiBaseUrl?: string
  fetchImpl?: FetchLike
  pollTimeoutSeconds?: number
  onLog?: (message: string) => void
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function splitTelegramText(
  text: string,
  limit = TELEGRAM_MESSAGE_LIMIT,
): string[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  if (trimmed.length <= limit) return [trimmed]

  const chunks: string[] = []
  let remaining = trimmed
  while (remaining.length > limit) {
    let cut = remaining.lastIndexOf('\n', limit)
    if (cut < Math.floor(limit / 2)) {
      cut = remaining.lastIndexOf(' ', limit)
    }
    if (cut < Math.floor(limit / 4)) cut = limit
    chunks.push(remaining.slice(0, cut).trim())
    remaining = remaining.slice(cut).trim()
  }
  if (remaining) chunks.push(remaining)
  return chunks.filter(chunk => chunk.length > 0)
}

export function parseTelegramUpdate(update: unknown): IncomingMessage | null {
  if (!update || typeof update !== 'object') return null
  const typed = update as TelegramUpdate
  const message = typed.message ?? typed.edited_message
  if (!message?.chat || !message.from) return null
  if (message.from.is_bot) return null

  // First version supports private chats only. Group messages are ignored.
  if (message.chat.type && message.chat.type !== 'private') return null

  const text = typeof message.text === 'string' ? message.text.trim() : ''
  if (!text) return null

  const displayName =
    [message.from.first_name, message.from.last_name]
      .filter(Boolean)
      .join(' ') ||
    message.from.username ||
    String(message.from.id)

  return {
    platform: 'telegram',
    userId: String(message.from.id),
    chatId: String(message.chat.id),
    username: message.from.username,
    displayName,
    text,
    isGroup: false,
  }
}

export async function validateTelegramToken(
  token: string,
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: boolean; username?: string; error?: string }> {
  try {
    const response = await fetchImpl(
      `${DEFAULT_API_BASE}/bot${token}/getMe`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      },
    )
    const json = (await response.json().catch(() => null)) as
      | TelegramApiResponse<{ username?: string }>
      | null
    if (!response.ok || !json?.ok) {
      return {
        ok: false,
        error: json?.description ?? `HTTP ${response.status}`,
      }
    }
    return { ok: true, username: json.result?.username }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export class TelegramAdapter implements PlatformAdapter {
  readonly platform = 'telegram'
  private offset = 0
  private running = false
  private controller = new AbortController()
  private readonly chatTails = new Map<string, Promise<void>>()
  private readonly apiBaseUrl: string
  private readonly fetchImpl: FetchLike
  private readonly pollTimeoutSeconds: number
  private readonly onLog?: (message: string) => void

  constructor(token: string, options: TelegramAdapterOptions = {}) {
    this.apiBaseUrl = (
      options.apiBaseUrl ?? DEFAULT_API_BASE
    ).replace(/\/$/, '')
    this.fetchImpl = options.fetchImpl ?? fetch
    this.pollTimeoutSeconds =
      options.pollTimeoutSeconds ?? POLL_TIMEOUT_SECONDS
    this.onLog = options.onLog
    this.token = token
  }

  private readonly token: string

  private apiUrl(method: string): string {
    return `${this.apiBaseUrl}/bot${this.token}/${method}`
  }

  private async call<T>(
    method: string,
    body: Record<string, unknown> = {},
  ): Promise<T> {
    const response = await this.fetchImpl(this.apiUrl(method), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: this.controller.signal,
    })
    const json = (await response.json().catch(() => null)) as
      | TelegramApiResponse<T>
      | null
    if (!response.ok || !json?.ok) {
      throw new Error(
        json?.description ?? `Telegram API ${method} failed (HTTP ${response.status})`,
      )
    }
    return json.result as T
  }

  async start(
    onMessage: (message: IncomingMessage) => void | Promise<void>,
  ): Promise<void> {
    if (this.running) return
    this.controller = new AbortController()
    this.running = true
    let failures = 0
    while (this.running && !this.controller.signal.aborted) {
      try {
        const updates = await this.call<TelegramUpdate[]>('getUpdates', {
          offset: this.offset,
          timeout: this.pollTimeoutSeconds,
          allowed_updates: ['message'],
        })
        failures = 0
        for (const update of updates ?? []) {
          if (typeof update.update_id === 'number') {
            this.offset = Math.max(this.offset, update.update_id + 1)
          }
          const incoming = parseTelegramUpdate(update)
          if (!incoming) continue
          this.dispatchIncoming(incoming, onMessage)
        }
      } catch (error) {
        if (!this.running || this.controller.signal.aborted) break
        this.onLog?.(
          `telegram poll error: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
        const backoff = Math.min(
          POLL_RETRY_BASE_MS * 2 ** Math.min(failures, 5),
          POLL_RETRY_MAX_MS,
        )
        failures += 1
        await delay(backoff, this.controller.signal)
      }
    }
  }

  private dispatchIncoming(
    incoming: IncomingMessage,
    onMessage: (message: IncomingMessage) => void | Promise<void>,
  ): void {
    const prev = this.chatTails.get(incoming.chatId) ?? Promise.resolve()
    const task = prev
      .then(async () => {
        if (!this.running || this.controller.signal.aborted) return
        await onMessage(incoming)
      })
      .catch(error => {
        this.onLog?.(
          `message handler error: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      })
      .finally(() => {
        if (this.chatTails.get(incoming.chatId) === task) {
          this.chatTails.delete(incoming.chatId)
        }
      })
    this.chatTails.set(incoming.chatId, task)
  }

  async stop(): Promise<void> {
    this.running = false
    this.controller.abort()
    await Promise.race([
      Promise.allSettled([...this.chatTails.values()]),
      delay(2_000),
    ])
    this.chatTails.clear()
  }

  private async sendChunks(chatId: string, text: string): Promise<void> {
    for (const chunk of splitTelegramText(text)) {
      const html = markdownToTelegramHtml(chunk)
      try {
        await this.call('sendMessage', {
          chat_id: chatId,
          text: html,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        })
      } catch {
        // Fall back to plain text if Telegram cannot parse the HTML.
        await this.call('sendMessage', {
          chat_id: chatId,
          text: chunk,
          disable_web_page_preview: true,
        })
      }
    }
  }

  async sendMessage(chatId: string, text: string): Promise<void> {
    await this.sendChunks(chatId, text)
  }

  async sendToUser(userId: string, text: string): Promise<void> {
    // In a private Telegram chat the chat id equals the user id.
    await this.sendChunks(userId, text)
  }
}
