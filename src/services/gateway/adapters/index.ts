import type { PlatformConfig } from '../types.js'
import { TelegramAdapter, type TelegramAdapterOptions } from './telegram.js'
import type { PlatformAdapter } from './types.js'

export type AdapterFactory = (
  config: PlatformConfig,
  options?: { onLog?: (message: string) => void },
) => PlatformAdapter

const adapters = new Map<string, AdapterFactory>([
  [
    'telegram',
    (config, options) =>
      new TelegramAdapter(config.token, options as TelegramAdapterOptions),
  ],
])

export function registerPlatformAdapter(
  platform: string,
  factory: AdapterFactory,
): void {
  adapters.set(platform, factory)
}

export function listSupportedPlatforms(): string[] {
  return [...adapters.keys()].sort()
}

export function isSupportedPlatform(platform: string): boolean {
  return adapters.has(platform)
}

export function createPlatformAdapter(
  config: PlatformConfig,
  options?: { onLog?: (message: string) => void },
): PlatformAdapter | null {
  const factory = adapters.get(config.platform)
  return factory ? factory(config, options) : null
}
