import type { Notification } from '../context/notifications.js'
import {
  getLatestVersion as defaultGetLatestVersion,
  type InstallStatus,
  installGlobalPackage as defaultInstallGlobalPackage,
  UPDATE_RECOVERY_GUIDANCE,
  UPDATE_RECOVERY_MESSAGE,
} from './autoUpdater.js'
import { shouldRemoveInstalledSymlinkForNpmUpdate } from './autoUpdaterRouting.js'
import {
  getGlobalConfig,
  type InstallMethod,
  type ReleaseChannel,
} from './config.js'
import { logForDebugging } from './debug.js'
import { errorMessage } from './errors.js'
import {
  detectGlobalPackageManager as defaultDetectGlobalPackageManager,
  type GlobalPackageManager,
} from './globalPackageManager.js'
import {
  installOrUpdateGakrCLIPackage as defaultInstallLocalPackage,
} from './localInstaller.js'
import {
  hasNativeDistribution as defaultHasNativeDistribution,
} from './nativeDistribution.js'
import {
  installLatest as defaultInstallNative,
  removeInstalledSymlink as defaultRemoveInstalledSymlink,
} from './nativeInstaller/index.js'
import {
  getPackageManager as defaultGetPackageManager,
  type PackageManager,
} from './nativeInstaller/packageManagers.js'
import { getInitialSettings } from './settings/settings.js'
import { resolveUpdateStrategy } from './updateStrategy.js'
import type { UpdateStrategy } from './updateStrategy.js'

export const UPDATE_LATER_MESSAGE = 'Update postponed.'

export type UpdateTarget = {
  target: string
  isChannel: boolean
  channel: ReleaseChannel
}

export type UpdateFlowDeps = {
  resolveStrategy: () => Promise<UpdateStrategy>
  getLatestVersion: (channel: ReleaseChannel) => Promise<string | null>
  getReleaseChannel: () => ReleaseChannel
  getCurrentVersion: () => string
  getPackageManager: () => Promise<PackageManager>
  getGlobalPackageManager: () => Promise<GlobalPackageManager | null>
  installGlobalPackage: (specificVersion?: string | null) => Promise<InstallStatus>
  installLocalPackage: (
    channel: ReleaseChannel,
    specificVersion?: string | null,
  ) => Promise<'success' | 'in_progress' | 'install_failed'>
  installNative: (
    channelOrVersion: string,
    force: boolean,
  ) => Promise<{
    latestVersion: string | null
    wasUpdated: boolean
    lockFailed?: boolean
    lockHolderPid?: number
  }>
  removeStaleNativeLauncher: () => Promise<boolean>
}

export async function removeStaleNativeLauncherForNpmUpdate(deps: {
  getConfig?: () => { installMethod?: InstallMethod }
  hasNativeDistribution?: () => boolean
  removeInstalledSymlink?: () => Promise<void>
} = {}): Promise<boolean> {
  const config = (deps.getConfig ?? getGlobalConfig)()
  if (
    shouldRemoveInstalledSymlinkForNpmUpdate(
      config.installMethod,
      (deps.hasNativeDistribution ?? defaultHasNativeDistribution)(),
    )
  ) {
    await (deps.removeInstalledSymlink ?? defaultRemoveInstalledSymlink)()
    return true
  }
  return false
}

const defaultDeps: UpdateFlowDeps = {
  resolveStrategy: resolveUpdateStrategy,
  getLatestVersion: channel => defaultGetLatestVersion(channel),
  getReleaseChannel: () => {
    const channel = getInitialSettings()?.autoUpdatesChannel
    return channel === 'stable' ? 'stable' : 'latest'
  },
  getCurrentVersion: () => MACRO.DISPLAY_VERSION,
  getPackageManager: defaultGetPackageManager,
  getGlobalPackageManager: defaultDetectGlobalPackageManager,
  installGlobalPackage: specificVersion =>
    defaultInstallGlobalPackage(specificVersion),
  installLocalPackage: (channel, specificVersion) =>
    defaultInstallLocalPackage(channel, specificVersion),
  installNative: (channelOrVersion, force) =>
    defaultInstallNative(channelOrVersion, force),
  removeStaleNativeLauncher: () => removeStaleNativeLauncherForNpmUpdate(),
}

export function createUpdateFlowDeps(
  overrides: Partial<UpdateFlowDeps> = {},
): UpdateFlowDeps {
  return { ...defaultDeps, ...overrides }
}

export function parseUpdateArgs(args: string | undefined): {
  force: boolean
  target?: string
} {
  const tokens = (args ?? '').trim().split(/\s+/).filter(Boolean)
  return {
    force: tokens.includes('--force'),
    target: tokens.find(token => !token.startsWith('--')),
  }
}

export function resolveUpdateTarget(
  requested: string | undefined,
  settingsChannel: ReleaseChannel,
): UpdateTarget {
  if (requested === undefined) {
    return { target: settingsChannel, isChannel: true, channel: settingsChannel }
  }
  if (requested === 'stable' || requested === 'latest') {
    return { target: requested, isChannel: true, channel: requested }
  }
  return { target: requested, isChannel: false, channel: settingsChannel }
}

export type UpdateCheckResult =
  | {
      type: 'blocked'
      reason: 'development' | 'third-party-build'
      currentVersion: string
      latestVersion: string | null
    }
  | {
      type: 'package-manager'
      manager: PackageManager
      currentVersion: string
      latestVersion: string | null
    }
  | {
      type: 'no-package-manager'
      currentVersion: string
      latestVersion: string | null
    }
  | {
      type: 'up-to-date'
      currentVersion: string
      latestVersion: string
    }
  | {
      type: 'update-available'
      currentVersion: string
      latestVersion: string
      strategy: UpdateStrategy
      via: string
      target: string
      isChannel: boolean
      channel: ReleaseChannel
    }
  | {
      type: 'error'
      message: string
      currentVersion: string
      latestVersion: string | null
      requiresLockRecovery?: boolean
    }

export type AvailableUpdate = Extract<
  UpdateCheckResult,
  { type: 'update-available' }
>

export async function checkForUpdate(
  options: { force: boolean; target?: string },
  deps: UpdateFlowDeps,
): Promise<UpdateCheckResult> {
  let currentVersion = ''
  try {
    currentVersion = deps.getCurrentVersion()
    const strategy = await deps.resolveStrategy()
    const targetInfo = resolveUpdateTarget(
      options.target,
      deps.getReleaseChannel(),
    )
    const latestRaw = targetInfo.isChannel
      ? await deps.getLatestVersion(targetInfo.channel)
      : targetInfo.target
    const latestVersion = latestRaw?.trim() || null
    logForDebugging(
      `Update: strategy=${JSON.stringify(strategy)} (force=${options.force}, target=${targetInfo.target})`,
    )

    if (strategy.action === 'blocked') {
      return {
        type: 'blocked',
        reason: strategy.reason,
        currentVersion,
        latestVersion,
      }
    }
    if (strategy.action === 'package-manager') {
      return {
        type: 'package-manager',
        manager: strategy.manager,
        currentVersion,
        latestVersion,
      }
    }

    let via: string
    if (strategy.action === 'native') {
      via = 'native build'
    } else if (strategy.method === 'local') {
      via = 'local install'
    } else {
      const manager = await deps.getGlobalPackageManager()
      if (!manager) {
        return {
          type: 'no-package-manager',
          currentVersion,
          latestVersion,
        }
      }
      via = manager
    }

    if (!latestVersion) {
      return {
        type: 'error',
        message: 'Failed to check for updates. Run with --debug for details.',
        currentVersion,
        latestVersion: null,
      }
    }
    if (!options.force && latestVersion === currentVersion.trim()) {
      return {
        type: 'up-to-date',
        currentVersion,
        latestVersion,
      }
    }
    return {
      type: 'update-available',
      currentVersion,
      latestVersion,
      strategy,
      via,
      target: targetInfo.target,
      isChannel: targetInfo.isChannel,
      channel: targetInfo.channel,
    }
  } catch (error) {
    logForDebugging(`Update check failed: ${errorMessage(error)}`, {
      level: 'error',
    })
    return {
      type: 'error',
      message: errorMessage(error),
      currentVersion,
      latestVersion: null,
    }
  }
}

export type UpdateInstallResult =
  | { type: 'success'; version: string; via: string }
  | { type: 'up-to-date'; version: string }
  | {
      type: 'error'
      message: string
      requiresLockRecovery?: boolean
    }

function statusToResult(
  status: InstallStatus,
  update: AvailableUpdate,
): UpdateInstallResult {
  switch (status) {
    case 'success':
      return { type: 'success', version: update.latestVersion, via: update.via }
    case 'no_permissions':
      return {
        type: 'error',
        message:
          'Insufficient permissions for the install. Re-run with the right permissions (e.g. sudo) or fix your install directory ownership.',
      }
    case 'termination_uncertain':
      return {
        type: 'error',
        message: UPDATE_RECOVERY_MESSAGE,
        requiresLockRecovery: true,
      }
    case 'in_progress':
      return {
        type: 'error',
        message: `Could not acquire the update lock. ${UPDATE_RECOVERY_GUIDANCE}`,
      }
    default:
      return {
        type: 'error',
        message: 'Install failed. Run with --debug for details.',
      }
  }
}

export async function installAvailableUpdate(
  update: AvailableUpdate,
  deps: UpdateFlowDeps,
  options: { force?: boolean } = {},
): Promise<UpdateInstallResult> {
  try {
    if (update.strategy.action === 'native') {
      const result = await deps.installNative(
        update.isChannel ? update.channel : update.target,
        options.force ?? false,
      )
      if (result.lockFailed) {
        return {
          type: 'error',
          message: 'Another install is in progress. Try again in a moment.',
        }
      }
      if (!result.latestVersion) {
        return { type: 'error', message: 'Failed to check for updates.' }
      }
      if (!result.wasUpdated || result.latestVersion === update.currentVersion) {
        return { type: 'up-to-date', version: result.latestVersion }
      }
      return {
        type: 'success',
        version: result.latestVersion,
        via: 'native build',
      }
    }

    if (update.strategy.action !== 'npm') {
      return {
        type: 'error',
        message: 'This installation cannot be updated automatically.',
      }
    }

    await deps.removeStaleNativeLauncher()
    const status =
      update.strategy.method === 'local'
        ? await deps.installLocalPackage(
            update.channel,
            update.isChannel ? null : update.target,
          )
        : await deps.installGlobalPackage(update.latestVersion)
    return statusToResult(status, update)
  } catch (error) {
    logForDebugging(`Update install failed: ${errorMessage(error)}`, {
      level: 'error',
    })
    return { type: 'error', message: errorMessage(error) }
  }
}

export type BackgroundUpdateNotification = {
  notification: Notification
  result: UpdateInstallResult
}

export function backgroundNotificationFor(
  result: UpdateInstallResult,
  fallbackVersion: string,
): Notification {
  if (result.type === 'success') {
    return {
      key: 'gakrcli-background-update',
      text: `GakrCLI updated to ${result.version} via ${result.via}. Restart GakrCLI to use the new version.`,
      color: 'success',
      priority: 'medium',
      timeoutMs: 12000,
    }
  }
  if (result.type === 'up-to-date') {
    return {
      key: 'gakrcli-background-update',
      text: `GakrCLI is already up to date (${result.version}).`,
      priority: 'low',
      timeoutMs: 8000,
    }
  }
  return {
    key: 'gakrcli-background-update',
    text: `GakrCLI update to ${fallbackVersion} failed: ${result.message}`,
    color: 'error',
    priority: 'medium',
    timeoutMs: 12000,
  }
}

export function startBackgroundUpdate(
  update: AvailableUpdate,
  deps: UpdateFlowDeps,
  notify: (notification: Notification) => void,
): Promise<UpdateInstallResult> {
  return installAvailableUpdate(update, deps).then(result => {
    try {
      notify(backgroundNotificationFor(result, update.latestVersion))
    } catch (error) {
      logForDebugging(`Update: background notification failed: ${errorMessage(error)}`, {
        level: 'error',
      })
    }
    return result
  })
}
