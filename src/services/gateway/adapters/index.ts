import type { PlatformConfig } from '../types.js'
import { TelegramAdapter, type TelegramAdapterOptions } from './telegram.js'
import { DiscordAdapter, type DiscordAdapterOptions } from './discord.js'
import type { PlatformAdapter } from './types.js'

export type PlatformStatus = 'ready' | 'development'

export interface PlatformInfo {
  name: string
  label: string
  status: PlatformStatus
  hint: string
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
])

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
