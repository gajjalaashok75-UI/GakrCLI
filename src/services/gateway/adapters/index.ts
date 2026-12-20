import type { PlatformConfig } from '../types.js'
import { TelegramAdapter, type TelegramAdapterOptions, validateTelegramToken } from './telegram.js'
import { DiscordAdapter, type DiscordAdapterOptions, validateDiscordToken } from './discord.js'
import { SlackAdapter, validateSlackToken } from './slack.js'
import type { PlatformAdapter } from './types.js'

export type PlatformStatus = 'ready' | 'development'

export interface PlatformInfo {
  name: string
  label: string
  status: PlatformStatus
  hint: string
  /** Example/placeholder text for the bot token input. */
  tokenExample?: string
}

export type PlatformTokenValidator = (
  token: string,
  fetchImpl?: typeof fetch,
) => Promise<{ ok: boolean; username?: string; error?: string }>

const tokenValidators = new Map<string, PlatformTokenValidator>()

export function registerPlatformValidator(
  platform: string,
  validator: PlatformTokenValidator,
): void {
  tokenValidators.set(platform.trim().toLowerCase(), validator)
}

export function getPlatformTokenValidator(
  platform: string,
): PlatformTokenValidator | undefined {
  return tokenValidators.get(platform.trim().toLowerCase())
}

export type AdapterFactory = (
  config: PlatformConfig,
  options?: { onLog?: (message: string) => void },
) => PlatformAdapter

// Registry of known messaging platforms. Telegram is fully implemented;
// WhatsApp and Discord are registered as names only and are under
// development (no adapter yet).
const platformRegistry = new Map<string, PlatformInfo>([
  [
    'telegram',
    {
      name: 'telegram',
      label: 'Telegram',
      status: 'ready',
      hint: 'Telegram bot (Bot API long polling)',
      tokenExample: '123456:ABC...',
    },
  ],
  [
    'whatsapp',
    {
      name: 'whatsapp',
      label: 'WhatsApp',
      status: 'development',
      hint: 'WhatsApp (under development)',
    },
  ],
  [
    'discord',
    {
      name: 'discord',
      label: 'Discord',
      status: 'ready',
      hint: 'Discord bot (Gateway WebSocket)',
      tokenExample: 'MTIz...',
    },
  ],
  [
    'slack',
    {
      name: 'slack',
      label: 'Slack',
      status: 'ready',
      hint: 'Slack bot (Socket Mode)',
      tokenExample: 'xoxb-...',
    },
  ],
])

const adapters = new Map<string, AdapterFactory>([
  [
    'telegram',
    (config, options) =>
      new TelegramAdapter(config.token, options as TelegramAdapterOptions),
  ],
  [
    'discord',
    (config, options) =>
      new DiscordAdapter(config.token, options as DiscordAdapterOptions),
  ],
  [
    'slack',
    (config, options) =>
      new SlackAdapter(config.token, config.appToken ?? '', options as any),
  ],
])

// Register token validators so the configure flow stays platform-agnostic.
registerPlatformValidator('telegram', validateTelegramToken)
registerPlatformValidator('discord', validateDiscordToken)
registerPlatformValidator('slack', validateSlackToken)

export function registerPlatformAdapter(
  platform: string,
  factory: AdapterFactory,
): void {
  adapters.set(platform, factory)
  if (!platformRegistry.has(platform)) {
    platformRegistry.set(platform, {
      name: platform,
      label: platform,
      status: 'ready',
      hint: platform,
    })
  }
}

export function registerPlatform(
  info: PlatformInfo,
): void {
  platformRegistry.set(info.name, info)
}

export function listPlatforms(): PlatformInfo[] {
  return [...platformRegistry.values()].sort((a, b) =>
    a.name.localeCompare(b.name),
  )
}

export function listSupportedPlatforms(): string[] {
  return [...platformRegistry.keys()].sort()
}

export function isSupportedPlatform(platform: string): boolean {
  return platformRegistry.has(platform.trim().toLowerCase())
}

export function getPlatformInfo(platform: string): PlatformInfo | undefined {
  return platformRegistry.get(platform.trim().toLowerCase())
}

export function isPlatformReady(platform: string): boolean {
  return getPlatformInfo(platform)?.status === 'ready'
}

export function createPlatformAdapter(
  config: PlatformConfig,
  options?: { onLog?: (message: string) => void },
): PlatformAdapter | null {
  const factory = adapters.get(config.platform)
  return factory ? factory(config, options) : null
}
