import { closeSync, mkdirSync, openSync, statSync } from 'fs'
import { dirname } from 'path'
import {
  buildCliLaunch,
  spawnCli,
} from '../../utils/cliLaunch.js'
import {
  getGatewayLogPath,
  getGatewayRootDir,
  listConfiguredPlatforms,
  loadAccess,
  loadGatewayState,
  loadPlatformConfig,
  removeGatewayState,
  saveGatewayState,
} from './config.js'
import type { PlatformConfig } from './types.js'

const STOP_TIMEOUT_MS = 10_000
const STOP_POLL_MS = 200
const SIGKILL_WAIT_MS = 500

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export async function getGatewayStatusReport(): Promise<string> {
  let state = loadGatewayState()
  let staleNote = ''
  if (state && !isProcessAlive(state.pid)) {
    removeGatewayState()
    staleNote = `Removed stale gateway state (PID ${state.pid} is not running).`
    state = null
  }

  const lines: string[] = []
  if (state) {
    lines.push('Gateway status: running')
    lines.push(`  PID: ${state.pid}`)
    lines.push(`  Started: ${state.startedAt}`)
    lines.push(`  Platforms: ${state.platforms.join(', ')}`)
    lines.push(`  Log: ${getGatewayLogPath()}`)
  } else {
    lines.push('Gateway status: stopped')
    if (staleNote) lines.push(`  ${staleNote}`)
  }

  lines.push('', 'Configured platforms:')
  const platforms = listConfiguredPlatforms()
  if (platforms.length === 0) {
    lines.push('  (none) Run: gakrcli gateway configure')
  } else {
    for (const platform of platforms) {
      const config = loadPlatformConfig(platform)
      if (!config) {
        lines.push(`  ${platform}: invalid config`)
        continue
      }
      const access = loadAccess(platform)
      lines.push(
        `  ${platform}: ${config.enabled ? 'enabled' : 'disabled'}, cwd=${config.cwd}, owners=${access.owners.length}, allowed=${access.allowed.length}, pending=${access.pending.length}`,
      )
    }
  }
  return lines.join('\n')
}

export async function startGateway(
  platformArg?: string,
): Promise<string> {
  const state = loadGatewayState()
  if (state && isProcessAlive(state.pid)) {
    return `Gateway is already running (PID: ${state.pid}). Run: gakrcli gateway stop`
  }
  if (state) removeGatewayState()

  const names = platformArg
    ? [platformArg.trim().toLowerCase()]
    : listConfiguredPlatforms()
  if (platformArg) {
    const config = loadPlatformConfig(names[0]!)
    if (!config) {
      return `Platform "${platformArg}" is not configured. Run: gakrcli gateway configure`
    }
    if (!config.enabled) {
      return `Platform "${platformArg}" is disabled. Run: gakrcli gateway configure`
    }
  }
  const configs: PlatformConfig[] = []
  for (const name of names) {
    const config = loadPlatformConfig(name)
    if (config?.enabled) configs.push(config)
  }
  if (configs.length === 0) {
    return 'No enabled gateway platform is configured. Run: gakrcli gateway configure'
  }
  for (const config of configs) {
    let cwdIsDirectory = false
    try {
      cwdIsDirectory = statSync(config.cwd).isDirectory()
    } catch {
      cwdIsDirectory = false
    }
    if (!cwdIsDirectory) {
      return `Working directory for ${config.platform} does not exist: ${config.cwd}. Run: gakrcli gateway configure`
    }
  }

  const logPath = getGatewayLogPath()
  mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 })

  const cliArgs = ['gateway', 'run']
  if (platformArg) cliArgs.push('--platform', names[0]!)
  const launch = buildCliLaunch(cliArgs, { env: process.env })
  const logFd = openSync(logPath, 'a')
  let child
  try {
    child = spawnCli(launch, {
      cwd: configs[0]!.cwd || process.cwd(),
      detached: true,
      stdio: ['ignore', logFd, logFd],
    })
  } finally {
    closeSync(logFd)
  }

  if (!child.pid) {
    return `Failed to start the gateway worker. Check the log: ${logPath}`
  }
  child.unref()

  const startedAt = new Date().toISOString()
  saveGatewayState({
    pid: child.pid,
    platforms: configs.map(config => config.platform),
    startedAt,
    cwd: configs[0]!.cwd,
  })

  return [
    `Gateway started (PID: ${child.pid}) for ${configs.map(config => config.platform).join(', ')}.`,
    `Log: ${logPath}`,
    'Run: gakrcli gateway status',
  ].join('\n')
}

export async function stopGateway(): Promise<string> {
  const state = loadGatewayState()
  if (!state) return 'Gateway is not running.\nRun: gakrcli gateway start'
  if (!isProcessAlive(state.pid)) {
    removeGatewayState()
    return `Gateway was not running (removed stale state for PID ${state.pid}).`
  }

  try {
    process.kill(state.pid, 'SIGTERM')
  } catch {
    removeGatewayState()
    return `Gateway was not running (removed stale state for PID ${state.pid}).`
  }

  const deadline = Date.now() + STOP_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (!isProcessAlive(state.pid)) {
      removeGatewayState()
      return `Gateway stopped (PID: ${state.pid}).\nRun: gakrcli gateway start`
    }
    await delay(STOP_POLL_MS)
  }

  try {
    process.kill(state.pid, 'SIGKILL')
  } catch {
    // Already dead.
  }
  await delay(SIGKILL_WAIT_MS)
  const alive = isProcessAlive(state.pid)
  removeGatewayState()
  return alive
    ? `Gateway did not stop cleanly (PID: ${state.pid}). Removed gateway state.\nRun: gakrcli gateway start`
    : `Gateway stopped (PID: ${state.pid}).\nRun: gakrcli gateway start`
}
