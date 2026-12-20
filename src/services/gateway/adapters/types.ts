import type { IncomingMessage } from '../types.js'

export interface PlatformAdapter {
  readonly platform: string
  /** Starts receiving messages. Resolves when the adapter stops. */
  start(onMessage: (message: IncomingMessage) => void | Promise<void>): Promise<void>
  stop(): Promise<void>
  sendMessage(chatId: string, text: string): Promise<void>
  /** Send a direct message addressed by platform user id. */
  sendToUser(userId: string, text: string): Promise<void>
}
