import type { EffortValue } from '../../../utils/effort.js'
import type {
  ChatApprovalState,
  ChatSessionState,
  GatewayBusyMode,
  PlatformConfig,
  SenderRole,
} from '../types.js'

export interface PromptCommandMatch {
  name: string
  description?: string
  model?: string
  effort?: EffortValue
  expand: (args: string) => Promise<string>
}

export interface ProviderProfileSummary {
  id: string
  name: string
  provider: string
  model?: string
}

export interface GatewayDeps {
  version: () => string
  listModels: () => Promise<string[]>
  listProviders: () => Promise<{
    profiles: ProviderProfileSummary[]
    activeId?: string
  }>
  useProvider: (idOrName: string) => Promise<string>
  listMcpServers: (
    cwd: string,
  ) => Promise<{ name: string; enabled: boolean }[]>
  setMcpEnabled: (
    cwd: string,
    name: string,
    enabled: boolean,
  ) => Promise<string>
  listPlugins: () => Promise<
    { id: string; name: string; enabled: boolean }[]
  >
  setPluginEnabled: (idOrName: string, enabled: boolean) => Promise<string>
  listSkills: (
    cwd: string,
  ) => Promise<{ name: string; description: string }[]>
  findPromptCommand: (
    cwd: string,
    name: string,
  ) => Promise<PromptCommandMatch | null>
}

export interface GatewayCommandContext {
  platform: string
  chatId: string
  chatKey: string
  userId: string
  username?: string
  displayName?: string
  role: Exclude<SenderRole, 'unknown'>
  config: PlatformConfig
  active: boolean
  getSession: () => ChatSessionState | undefined
  updateSession: (patch: Partial<ChatSessionState>) => ChatSessionState
  clearSession: () => ChatSessionState
  listSessions: () => ChatSessionState[]
  getApproval: () => ChatApprovalState
  updateApproval: (
    updater: (previous: ChatApprovalState) => ChatApprovalState,
  ) => ChatApprovalState
  stopTurn: () => boolean
  getQueue: () => string[]
  clearQueue: () => number
  pendingPermission: () =>
    | { toolUseId: string; toolName: string }
    | undefined
  respondToPermission: (
    behavior: 'allow' | 'deny',
    always?: boolean,
  ) => string
  notifyUser: (userId: string, text: string) => Promise<void>
  deps: GatewayDeps
}

export type GatewayCommandOutcome =
  | string
  | { type: 'prompt'; prompt: string; mode?: GatewayBusyMode }

export interface GatewayCommand {
  name: string
  aliases?: string[]
  description: string
  argumentHint?: string
  ownerOnly?: boolean
  run: (
    context: GatewayCommandContext,
    args: string,
  ) => Promise<GatewayCommandOutcome> | GatewayCommandOutcome
}
