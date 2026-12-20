export type GatewayPlatform = string

/** Gateway-level permission modes. `interactive` asks in chat for each tool. */
export type GatewayPermissionMode = 'interactive' | 'acceptEdits' | 'plan'

/** What happens when a prompt arrives while this chat has an active turn. */
export type GatewayBusyMode = 'steer' | 'queue' | 'interrupt'

export interface PlatformConfig {
  platform: GatewayPlatform
  enabled: boolean
  token: string
  /** Secondary token (e.g. Slack app token for Socket Mode). */
  appToken?: string
  cwd: string
  permissionMode: GatewayPermissionMode
  autoApprove: boolean
  updatedAt: string
}

export interface PairingRequest {
  code: string
  userId: string
  username?: string
  displayName?: string
  createdAt: string
}

export interface AccessState {
  owners: string[]
  allowed: string[]
  pending: PairingRequest[]
}

export interface ChatSessionState {
  sessionId: string
  userId: string
  title?: string
  model?: string
  effort?: string
  permissionMode?: GatewayPermissionMode
  busyMode?: GatewayBusyMode
  cwd?: string
  updatedAt: string
}

export interface SessionsState {
  chats: Record<string, ChatSessionState>
  /** Previous sessions for a chat, newest last. */
  history: Record<string, ChatSessionState[]>
}

export interface ChatApprovalState {
  /** Overrides the platform default for this chat when set. */
  autoApprove?: boolean
  allowedTools: string[]
}

export interface ApprovalsState {
  chats: Record<string, ChatApprovalState>
}

export interface GatewayWorkerState {
  pid: number
  platforms: string[]
  startedAt: string
  cwd?: string
}

export type SenderRole = 'owner' | 'allowed' | 'unknown'

export interface IncomingMessage {
  platform: GatewayPlatform
  userId: string
  chatId: string
  username?: string
  displayName?: string
  text: string
  isGroup?: boolean
}
