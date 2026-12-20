import { statSync } from 'fs'
import { resolve } from 'path'
import {
  getPlatformInfo,
  getPlatformTokenValidator,
  isSupportedPlatform,
  listPlatforms,
  listSupportedPlatforms,
  type PlatformTokenValidator,
} from './adapters/index.js'
import { setOwners } from './access.js'
import {
  ensurePlatformStateFiles,
  getPlatformConfigPath,
  isGatewayPermissionMode,
  listConfiguredPlatforms,
  loadAccess,
  loadPlatformConfig,
  savePlatformConfig,
} from './config.js'
import type {
  GatewayPermissionMode,
  PlatformConfig,
} from './types.js'

export interface ConfigureInput {
  platform: string
  token: string
  appToken?: string
  ownerIds: string[]
  cwd: string
  permissionMode: GatewayPermissionMode
  autoApprove: boolean
}

export type AskFn = (
  question: string,
  options?: { defaultValue?: string; mask?: boolean },
) => Promise<string>

export interface InteractiveConfigureOptions {
  validateToken?: PlatformTokenValidator
  onInfo?: (message: string) => void
}

export function parseOwnerIds(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[,\s]+/)
        .map(value => value.trim())
        .filter(Boolean),
    ),
  ]
}

export function maskToken(token: string): string {
  const colon = token.indexOf(':')
  if (colon > 0) return `${token.slice(0, colon)}:***`
  return token ? '***' : '(none)'
}

export function normalizeConfigureMode(
  raw: string,
): GatewayPermissionMode | null {
  const value = raw.trim().toLowerCase()
  if (!value) return 'interactive'
  if (value === 'interactive' || value === 'default' || value === 'ask') {
    return 'interactive'
  }
  if (
    value === 'acceptedits' ||
    value === 'accept-edits' ||
    value === 'accept_edits'
  ) {
    return 'acceptEdits'
  }
  if (value === 'plan') return 'plan'
  return null
}

export function saveGatewayPlatformConfig(
  input: ConfigureInput,
): PlatformConfig {
  const platform = input.platform.trim().toLowerCase()
  if (!platform) throw new Error('Platform is required.')
  if (!isSupportedPlatform(platform)) {
    throw new Error(
      `Unsupported platform: ${platform}. Supported: ${listSupportedPlatforms().join(', ')}`,
    )
  }
  const token = input.token.trim()
  if (!token) throw new Error('Bot token is required.')
  const cwd = input.cwd.trim()
    ? resolve(input.cwd.trim())
    : process.cwd()
  let cwdIsDirectory = false
  try {
    cwdIsDirectory = statSync(cwd).isDirectory()
  } catch {
    cwdIsDirectory = false
  }
  if (!cwdIsDirectory) {
    throw new Error(`Working directory does not exist: ${cwd}`)
  }
  const permissionMode = isGatewayPermissionMode(input.permissionMode)
    ? input.permissionMode
    : 'interactive'

  const config = savePlatformConfig({
    platform,
    enabled: true,
    token,
    appToken: input.appToken,
    cwd,
    permissionMode,
    autoApprove: input.autoApprove === true,
    updatedAt: new Date().toISOString(),
  })
  setOwners(platform, input.ownerIds)

  // Create the other per-platform state files so the state layout is visible.
  ensurePlatformStateFiles(platform)
  return config
}

export function summarizeConfig(config: PlatformConfig): string {
  const access = loadAccess(config.platform)
  return [
    `Gateway configured for ${config.platform}`,
    `  Bot token: ${maskToken(config.token)}`,
    `  Owners: ${access.owners.length > 0 ? access.owners.join(', ') : '(none)'}`,
    `  Working directory: ${config.cwd}`,
    `  Permission mode: ${config.permissionMode}`,
    `  Auto-approve: ${config.autoApprove ? 'on' : 'off'}`,
    `  Config file: ${getPlatformConfigPath(config.platform)}`,
    '',
    'Run: gakrcli gateway start',
  ].join('\n')
}

export async function runInteractiveConfigure(
  ask: AskFn,
  options: InteractiveConfigureOptions = {},
): Promise<PlatformConfig> {
  const info = options.onInfo ?? (() => {})

  const configuredPlatforms = listConfiguredPlatforms()
  if (configuredPlatforms.length > 0) {
    info(`Already configured platforms: ${configuredPlatforms.join(', ')}`)
  }
  info(
    `Available platforms: ${listPlatforms()
      .map(p => `${p.name} (${p.status === 'development' ? 'under development' : 'ready'})`)
      .join(', ')}`,
  )
  const platformInput = (
    await ask(`Platform (${listSupportedPlatforms().join(', ')})`, {
      defaultValue: 'telegram',
    })
  )
    .trim()
    .toLowerCase()
  const platform = platformInput || 'telegram'
  if (!isSupportedPlatform(platform)) {
    throw new Error(
      `Unsupported platform: ${platform}. Supported: ${listSupportedPlatforms().join(', ')}`,
    )
  }
  const platformInfo = getPlatformInfo(platform)
  if (!platformInfo || platformInfo.status !== 'ready') {
    throw new Error(
      `Platform "${platform}" is under development and cannot be configured yet.`,
    )
  }

  const existing = loadPlatformConfig(platform)
  const existingOwners = loadAccess(platform).owners
  if (existing) {
    info(
      `Platform "${platform}" is already configured; leave token blank to keep the existing one.`,
    )
  }

  const tokenLabel = `${platformInfo.label} bot token`
  let token: string
  if (existing?.token) {
    const tokenInput = (
      await ask(`${tokenLabel} (leave empty to keep existing)`, { mask: true })
    ).trim()
    token = tokenInput || existing.token
  } else {
    token = (await ask(tokenLabel)).trim()
  }
  if (!token) throw new Error('Bot token is required.')

  // Slack Socket Mode also needs an app-level token.
  let appToken: string | undefined = existing?.appToken
  if (platform === 'slack') {
    const appTokenLabel = 'Slack app-level token (xapp-...)'
    if (existing?.appToken) {
      const input = (
        await ask(`${appTokenLabel} (leave empty to keep existing)`, { mask: true })
      ).trim()
      appToken = input || existing.appToken
    } else {
      appToken = (await ask(appTokenLabel)).trim()
    }
    if (!appToken) throw new Error('Slack app-level token is required.')
  }

  const validator = options.validateToken ?? getPlatformTokenValidator(platform)
  if (validator) {
    const label = getPlatformInfo(platform)?.label ?? platform
    info(`Checking the ${label} token...`)
    const check = await validator(token)
    if (check.ok) {
      info(
        `${label} token OK${check.username ? ` (@${check.username})` : ''}.`,
      )
    } else {
      info(`${label} rejected the token: ${check.error ?? 'unknown error'}`)
      const keep = (
        await ask('Save this token anyway? (y/N)', { defaultValue: 'n' })
      )
        .trim()
        .toLowerCase()
      if (!['y', 'yes', 'true', '1'].includes(keep)) {
        throw new Error('Configuration cancelled.')
      }
    }
  }

  const ownersInput = (
    await ask(
      'Owner user IDs, comma-separated (optional; message the bot to see your ID)',
      { defaultValue: existingOwners.join(',') },
    )
  ).trim()
  const ownerIds = parseOwnerIds(ownersInput)

  const cwdInput = (
    await ask('Working directory for the agent', {
      defaultValue: existing?.cwd ?? process.cwd(),
    })
  ).trim()
  const cwd = cwdInput || existing?.cwd || process.cwd()

  const modeInput = (
    await ask(
      'Permission mode: interactive, acceptEdits, or plan',
      { defaultValue: existing?.permissionMode ?? 'interactive' },
    )
  ).trim()
  const permissionMode = normalizeConfigureMode(modeInput)
  if (!permissionMode) {
    throw new Error(`Invalid permission mode: ${modeInput}`)
  }

  const autoInput = (
    await ask('Auto-approve all tool calls? (y/N)', {
      defaultValue: existing?.autoApprove ? 'y' : 'n',
    })
  )
    .trim()
    .toLowerCase()
  const autoApprove = ['y', 'yes', 'true', '1'].includes(autoInput)

  return saveGatewayPlatformConfig({
    platform,
    token,
    appToken,
    ownerIds,
    cwd,
    permissionMode,
    autoApprove,
  })
}
