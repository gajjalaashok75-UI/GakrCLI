import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'fs'
import { dirname, join } from 'path'
import { getGakrCLIConfigHomeDir } from '../../utils/envUtils.js'
import type {
  AccessState,
  ApprovalsState,
  GatewayPermissionMode,
  GatewayWorkerState,
  PlatformConfig,
  SessionsState,
} from './types.js'

const PRIVATE_DIR_MODE = 0o700
const PRIVATE_FILE_MODE = 0o600

export function getGatewayRootDir(): string {
  return join(getGakrCLIConfigHomeDir(), 'gateway')
}

export function getPlatformDir(platform: string): string {
  return join(getGatewayRootDir(), platform)
}

function platformFile(platform: string, name: string): string {
  return join(getPlatformDir(platform), name)
}

export function getPlatformConfigPath(platform: string): string {
  return platformFile(platform, 'config.json')
}

export function getAccessPath(platform: string): string {
  return platformFile(platform, 'access.json')
}

export function getSessionsPath(platform: string): string {
  return platformFile(platform, 'sessions.json')
}

export function getApprovalsPath(platform: string): string {
  return platformFile(platform, 'approvals.json')
}

export function getGatewayStatePath(): string {
  return join(getGatewayRootDir(), 'gateway.json')
}

export function getGatewayLogPath(): string {
  return join(getGatewayRootDir(), 'gateway.log')
}

function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE })
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(filePath, 'utf-8')) as T
  } catch {
    return fallback
  }
}

function ensureJsonFile(filePath: string, data: unknown): void {
  ensurePrivateDir(dirname(filePath))
  try {
    writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, {
      encoding: 'utf-8',
      mode: PRIVATE_FILE_MODE,
      flag: 'wx',
    })
  } catch {
    // File already exists or cannot be created; leave the existing file alone.
  }
  try {
    chmodSync(filePath, PRIVATE_FILE_MODE)
  } catch {
    // chmod is best-effort on Windows
  }
}

function writeJsonFile(filePath: string, data: unknown): void {
  ensurePrivateDir(dirname(filePath))
  const content = `${JSON.stringify(data, null, 2)}\n`
  const tmpPath = `${filePath}.tmp-${process.pid}`
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf-8', mode: PRIVATE_FILE_MODE })
    renameSync(tmpPath, filePath)
  } catch {
    // Windows can block rename over an open file; fall back to a direct write.
    try {
      unlinkSync(tmpPath)
    } catch {
      // tmp file may not exist
    }
    writeFileSync(filePath, content, { encoding: 'utf-8', mode: PRIVATE_FILE_MODE })
  }
  try {
    chmodSync(filePath, PRIVATE_FILE_MODE)
  } catch {
    // chmod is best-effort on Windows
  }
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

export function isGatewayPermissionMode(
  value: unknown,
): value is GatewayPermissionMode {
  return value === 'interactive' || value === 'acceptEdits' || value === 'plan'
}

export function loadPlatformConfig(platform: string): PlatformConfig | null {
  const raw = readJsonFile<Partial<PlatformConfig> | null>(
    getPlatformConfigPath(platform),
    null,
  )
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.token !== 'string' || raw.token.trim() === '') return null
  return {
    platform,
    enabled: raw.enabled !== false,
    token: raw.token,
    appToken:
      typeof raw.appToken === 'string' && raw.appToken.trim()
        ? raw.appToken.trim()
        : undefined,
    cwd: typeof raw.cwd === 'string' && raw.cwd ? raw.cwd : process.cwd(),
    permissionMode: isGatewayPermissionMode(raw.permissionMode)
      ? raw.permissionMode
      : 'interactive',
    autoApprove: raw.autoApprove === true,
    updatedAt:
      typeof raw.updatedAt === 'string'
        ? raw.updatedAt
        : new Date().toISOString(),
  }
}

export function savePlatformConfig(config: PlatformConfig): PlatformConfig {
  const next: PlatformConfig = {
    ...config,
    updatedAt: new Date().toISOString(),
  }
  writeJsonFile(getPlatformConfigPath(config.platform), next)
  return next
}

export function listConfiguredPlatforms(): string[] {
  const root = getGatewayRootDir()
  if (!existsSync(root)) return []
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter(
        entry =>
          entry.isDirectory() &&
          existsSync(join(root, entry.name, 'config.json')),
      )
      .map(entry => entry.name)
      .sort()
  } catch {
    return []
  }
}

export function loadAccess(platform: string): AccessState {
  const raw = readJsonFile<Partial<AccessState> | null>(
    getAccessPath(platform),
    null,
  )
  return {
    owners: asStringArray(raw?.owners),
    allowed: asStringArray(raw?.allowed),
    pending: Array.isArray(raw?.pending) ? raw!.pending : [],
  }
}

export function saveAccess(platform: string, state: AccessState): void {
  writeJsonFile(getAccessPath(platform), state)
}

export function ensurePlatformStateFiles(platform: string): void {
  ensureJsonFile(getSessionsPath(platform), { chats: {}, history: {} })
  ensureJsonFile(getApprovalsPath(platform), { chats: {} })
}

export function loadSessions(platform: string): SessionsState {
  const raw = readJsonFile<Partial<SessionsState> | null>(
    getSessionsPath(platform),
    null,
  )
  const chats =
    raw && typeof raw.chats === 'object' && raw.chats !== null
      ? raw.chats
      : {}
  const history =
    raw && typeof raw.history === 'object' && raw.history !== null
      ? raw.history
      : {}
  return { chats, history }
}

export function saveSessions(platform: string, state: SessionsState): void {
  writeJsonFile(getSessionsPath(platform), state)
}

export function loadApprovals(platform: string): ApprovalsState {
  const raw = readJsonFile<Partial<ApprovalsState> | null>(
    getApprovalsPath(platform),
    null,
  )
  const chats =
    raw && typeof raw.chats === 'object' && raw.chats !== null
      ? raw.chats
      : {}
  return { chats }
}

export function saveApprovals(platform: string, state: ApprovalsState): void {
  writeJsonFile(getApprovalsPath(platform), state)
}

export function loadGatewayState(): GatewayWorkerState | null {
  const raw = readJsonFile<Partial<GatewayWorkerState> | null>(
    getGatewayStatePath(),
    null,
  )
  if (!raw || typeof raw.pid !== 'number') return null
  return {
    pid: raw.pid,
    platforms: asStringArray(raw.platforms),
    startedAt:
      typeof raw.startedAt === 'string'
        ? raw.startedAt
        : new Date().toISOString(),
    cwd: typeof raw.cwd === 'string' ? raw.cwd : undefined,
  }
}

export function saveGatewayState(state: GatewayWorkerState): void {
  writeJsonFile(getGatewayStatePath(), state)
}

export function removeGatewayState(): void {
  try {
    unlinkSync(getGatewayStatePath())
  } catch {
    // State file may not exist.
  }
}
