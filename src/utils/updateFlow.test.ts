import { describe, expect, test } from 'bun:test'
import { withMockMacro } from 'src/test/mockMacro.js'
import type { Notification } from '../context/notifications.js'
import type { InstallStatus } from './autoUpdater.js'

type TextNotification = Extract<Notification, { text: string }>

function asTextNotification(notification: Notification): TextNotification {
  if (!('text' in notification)) {
    throw new Error('Expected text notification')
  }
  return notification
}
import type { UpdateFlowDeps } from './updateFlow.js'
import {
  backgroundNotificationFor,
  checkForUpdate,
  createUpdateFlowDeps,
  installAvailableUpdate,
  parseUpdateArgs,
  resolveUpdateTarget,
  startBackgroundUpdate,
} from './updateFlow.js'

function makeDeps(
  overrides: Partial<UpdateFlowDeps> = {},
): UpdateFlowDeps {
  return {
    resolveStrategy: async () => ({ action: 'npm', method: 'global' }),
    getLatestVersion: async () => '2.0.0',
    getReleaseChannel: () => 'latest',
    getCurrentVersion: () => '1.0.0',
    getPackageManager: async () => 'unknown',
    getGlobalPackageManager: async () => 'npm',
    installGlobalPackage: async () => 'success',
    installLocalPackage: async () => 'success',
    installNative: async () => ({
      latestVersion: '2.0.0',
      wasUpdated: true,
      lockFailed: false,
    }),
    removeStaleNativeLauncher: async () => false,
    ...overrides,
  }
}

async function availableUpdate(
  overrides: Partial<UpdateFlowDeps> = {},
) {
  const result = await checkForUpdate(
    { force: false, target: undefined },
    makeDeps(overrides),
  )
  if (result.type !== 'update-available') {
    throw new Error(`Expected update-available, got ${result.type}`)
  }
  return result
}

describe('parseUpdateArgs', () => {
  test('parses force, channel and specific target', () => {
    expect(parseUpdateArgs('')).toEqual({ force: false, target: undefined })
    expect(parseUpdateArgs('stable --force')).toEqual({
      force: true,
      target: 'stable',
    })
    expect(parseUpdateArgs('1.2.3')).toEqual({
      force: false,
      target: '1.2.3',
    })
  })
})

describe('resolveUpdateTarget', () => {
  test('uses the configured channel when no target is passed', () => {
    expect(resolveUpdateTarget(undefined, 'stable')).toEqual({
      target: 'stable',
      isChannel: true,
      channel: 'stable',
    })
    expect(resolveUpdateTarget(undefined, 'latest')).toEqual({
      target: 'latest',
      isChannel: true,
      channel: 'latest',
    })
  })

  test('honours explicit channels and exact versions', () => {
    expect(resolveUpdateTarget('stable', 'latest')).toEqual({
      target: 'stable',
      isChannel: true,
      channel: 'stable',
    })
    expect(resolveUpdateTarget('latest', 'stable')).toEqual({
      target: 'latest',
      isChannel: true,
      channel: 'latest',
    })
    expect(resolveUpdateTarget('1.2.3', 'stable')).toEqual({
      target: '1.2.3',
      isChannel: false,
      channel: 'stable',
    })
  })
})

describe('checkForUpdate', () => {
  test('reports already up to date with both versions', async () => {
    const result = await checkForUpdate(
      { force: false, target: undefined },
      makeDeps({ getLatestVersion: async () => '1.0.0' }),
    )
    expect(result).toEqual({
      type: 'up-to-date',
      currentVersion: '1.0.0',
      latestVersion: '1.0.0',
    })
  })

  test('reports an update available for npm global installs', async () => {
    const result = await checkForUpdate(
      { force: false, target: undefined },
      makeDeps(),
    )
    expect(result).toMatchObject({
      type: 'update-available',
      currentVersion: '1.0.0',
      latestVersion: '2.0.0',
      via: 'npm',
      target: 'latest',
      isChannel: true,
      channel: 'latest',
    })
  })

  test('reports development builds without installing and still fetches latest', async () => {
    const result = await checkForUpdate(
      { force: true, target: undefined },
      makeDeps({
        resolveStrategy: async () => ({
          action: 'blocked',
          reason: 'development',
        }),
      }),
    )
    expect(result).toEqual({
      type: 'blocked',
      reason: 'development',
      currentVersion: '1.0.0',
      latestVersion: '2.0.0',
    })
  })

  test('reports third-party builds as blocked', async () => {
    const result = await checkForUpdate(
      { force: false, target: undefined },
      makeDeps({
        resolveStrategy: async () => ({
          action: 'blocked',
          reason: 'third-party-build',
        }),
      }),
    )
    expect(result).toMatchObject({ type: 'blocked', reason: 'third-party-build' })
  })

  test('reports package-manager managed installs with their manager', async () => {
    const result = await checkForUpdate(
      { force: false, target: undefined },
      makeDeps({
        resolveStrategy: async () => ({
          action: 'package-manager',
          manager: 'homebrew',
        }),
      }),
    )
    expect(result).toMatchObject({
      type: 'package-manager',
      manager: 'homebrew',
      currentVersion: '1.0.0',
      latestVersion: '2.0.0',
    })
  })

  test('reports a missing package manager for global npm installs', async () => {
    const result = await checkForUpdate(
      { force: false, target: undefined },
      makeDeps({ getGlobalPackageManager: async () => null }),
    )
    expect(result).toMatchObject({
      type: 'no-package-manager',
      currentVersion: '1.0.0',
      latestVersion: '2.0.0',
    })
  })

  test('reports lookup failures as errors', async () => {
    const result = await checkForUpdate(
      { force: false, target: undefined },
      makeDeps({ getLatestVersion: async () => null }),
    )
    expect(result).toMatchObject({
      type: 'error',
      currentVersion: '1.0.0',
      latestVersion: null,
    })
  })

  test('uses the configured stable channel and stable version', async () => {
    const channels: string[] = []
    const result = await checkForUpdate(
      { force: false, target: undefined },
      makeDeps({
        getReleaseChannel: () => 'stable',
        getLatestVersion: async channel => {
          channels.push(channel)
          return '2.0.0-stable'
        },
      }),
    )
    expect(channels).toEqual(['stable'])
    expect(result).toMatchObject({
      type: 'update-available',
      latestVersion: '2.0.0-stable',
      channel: 'stable',
      target: 'stable',
    })
  })

  test('manual update checks remain available with DISABLE_AUTOUPDATER set', async () => {
    const previous = process.env.DISABLE_AUTOUPDATER
    process.env.DISABLE_AUTOUPDATER = '1'
    try {
      const result = await checkForUpdate(
        { force: false, target: undefined },
        makeDeps(),
      )
      expect(result.type).toBe('update-available')
    } finally {
      if (previous === undefined) {
        delete process.env.DISABLE_AUTOUPDATER
      } else {
        process.env.DISABLE_AUTOUPDATER = previous
      }
    }
  })
})

describe('installAvailableUpdate', () => {
  test('update now installs the checked version globally and reports success', async () => {
    const installed: Array<string | null | undefined> = []
    let cleaned = 0
    const deps = makeDeps({
      installGlobalPackage: async version => {
        installed.push(version)
        return 'success'
      },
      removeStaleNativeLauncher: async () => {
        cleaned++
        return true
      },
    })
    const result = await installAvailableUpdate(await availableUpdate(), deps)
    expect(result).toEqual({
      type: 'success',
      version: '2.0.0',
      via: 'npm',
    })
    expect(installed).toEqual(['2.0.0'])
    expect(cleaned).toBe(1)
  })

  test('update now uses local installer for npm-local installs', async () => {
    const calls: Array<[string, string | null | undefined]> = []
    const deps = makeDeps({
      resolveStrategy: async () => ({ action: 'npm', method: 'local' }),
      installLocalPackage: async (channel, version) => {
        calls.push([channel, version])
        return 'success'
      },
    })
    const result = await installAvailableUpdate(
      await availableUpdate({ resolveStrategy: deps.resolveStrategy }),
      deps,
    )
    expect(result).toMatchObject({ type: 'success', version: '2.0.0' })
    expect(calls).toEqual([['latest', null]])
  })

  test('maps installer failures and lock contention to errors', async () => {
    const cases: Array<[InstallStatus, string]> = [
      ['no_permissions', 'Insufficient permissions'],
      ['install_failed', 'Install failed'],
      ['in_progress', 'Could not acquire the update lock'],
    ]
    for (const [status, expected] of cases) {
      const deps = makeDeps({ installGlobalPackage: async () => status })
      const result = await installAvailableUpdate(await availableUpdate(), deps)
      expect(result.type).toBe('error')
      if (result.type === 'error') {
        expect(result.message).toContain(expected)
        expect(result.requiresLockRecovery).toBeUndefined()
      }
    }
  })

  test('maps uncertain termination to recovery guidance without manual install hint', async () => {
    const deps = makeDeps({
      installGlobalPackage: async () => 'termination_uncertain',
    })
    const result = await installAvailableUpdate(await availableUpdate(), deps)
    expect(result.type).toBe('error')
    if (result.type === 'error') {
      expect(result.message).toContain('Installer may still be running')
      expect(result.message).toContain('update-lock recovery')
      expect(result.requiresLockRecovery).toBe(true)
    }
  })

  test('handles thrown installer errors', async () => {
    const deps = makeDeps({
      installGlobalPackage: async () => {
        throw new Error('network down')
      },
    })
    const result = await installAvailableUpdate(await availableUpdate(), deps)
    expect(result).toEqual({ type: 'error', message: 'network down' })
  })
})

describe('background updates', () => {
  test('notifies completion without blocking or restarting', async () => {
    const notifications: TextNotification[] = []
    const result = await startBackgroundUpdate(
      await availableUpdate({ installGlobalPackage: async () => 'success' }),
      makeDeps(),
      notification => {
        notifications.push(asTextNotification(notification))
      },
    )
    expect(result).toMatchObject({ type: 'success', version: '2.0.0' })
    expect(notifications).toHaveLength(1)
    expect(notifications[0]?.key).toBe('gakrcli-background-update')
    expect(notifications[0]?.text).toContain('updated to 2.0.0')
    expect(notifications[0]?.text).toContain('Restart GakrCLI')
  })

  test('notifies background failures', async () => {
    const notifications: TextNotification[] = []
    const deps = makeDeps({
      installGlobalPackage: async () => 'termination_uncertain',
    })
    const result = await startBackgroundUpdate(
      await availableUpdate({ installGlobalPackage: deps.installGlobalPackage }),
      deps,
      notification => {
        notifications.push(asTextNotification(notification))
      },
    )
    expect(result).toMatchObject({
      type: 'error',
      requiresLockRecovery: true,
    })
    expect(notifications[0]?.color).toBe('error')
    expect(notifications[0]?.text).toContain('failed')
    expect(notifications[0]?.text).toContain('Installer may still be running')
  })

  test('builds a notification for up-to-date background results', () => {
    expect(
      backgroundNotificationFor(
        { type: 'up-to-date', version: '2.0.0' },
        '2.0.0',
      ),
    ).toMatchObject({
      key: 'gakrcli-background-update',
      text: 'GakrCLI is already up to date (2.0.0).',
    })
  })
})

describe('createUpdateFlowDeps', () => {
  test('overrides only the requested dependencies', () => {
    const deps = createUpdateFlowDeps({
      getCurrentVersion: () => '9.9.9',
    })
    expect(deps.getCurrentVersion()).toBe('9.9.9')
    expect(typeof deps.resolveStrategy).toBe('function')
  })
})

test('manual flow is independent of automatic background disabling', async () => {
  await withMockMacro(
    { PACKAGE_URL: '@gakr-gakr/gakrcli', DISPLAY_VERSION: '1.0.0' },
    async () => {
      const deps = createUpdateFlowDeps({
        resolveStrategy: async () => ({ action: 'npm', method: 'global' }),
        getLatestVersion: async () => '2.0.0',
        getGlobalPackageManager: async () => 'npm',
      })
      expect(
        (
          await checkForUpdate({ force: false, target: undefined }, deps)
        ).type,
      ).toBe('update-available')
    },
  )
})
