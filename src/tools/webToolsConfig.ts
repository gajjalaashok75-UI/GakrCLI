/**
 * Web tool settings shared by WebSearchTool and WebFetchTool.
 *
 * Values configured from the `/web-tools` panel are written to the user
 * settings file (`settings.json`, or `cowork_settings.json` in cowork mode).
 * They are read here directly rather than through `utils/settings/settings.ts`:
 * that module transitively imports the tool registry (`src/tools.ts`), which
 * imports WebSearchTool, which imports the providers — importing it from a
 * provider creates a module cycle that breaks provider initialization.
 *
 * The matching environment variable is used as a fallback, so a shell export
 * still works when nothing is configured in the panel.
 */

import { join } from 'path'
import { getGakrCLIConfigHomeDir, isEnvTruthy } from '../utils/envUtils.js'
import { readFileSync } from '../utils/fileRead.js'
import { safeParseJSON } from '../utils/json.js'

export interface WebToolsSettings {
  webSearchAdapter?: string
  webFetchAdapter?: string
  tavilyApiKey?: string
  tavilyEndpointUrl?: string
  firecrawlApiKey?: string
  firecrawlApiUrl?: string
  exaApiKey?: string
  braveApiKey?: string
  bingApiKey?: string
  webFetchHttpTimeoutMs?: number
}

const SETTINGS_CACHE_TTL_MS = 1_000

let cachedSettings: WebToolsSettings | null = null
let cachedAt = 0

function readSettingsFile(path: string): WebToolsSettings {
  try {
    const data = safeParseJSON(readFileSync(path), false)
    if (data && typeof data === 'object') return data as WebToolsSettings
  } catch {
    // Missing or unreadable settings file — nothing configured there.
  }
  return {}
}

function readUserSettings(): WebToolsSettings {
  const now = Date.now()
  if (cachedSettings && now - cachedAt < SETTINGS_CACHE_TTL_MS) {
    return cachedSettings
  }

  const configDir = getGakrCLIConfigHomeDir()
  const merged: WebToolsSettings = {
    ...readSettingsFile(join(configDir, 'settings.json')),
  }
  if (isEnvTruthy(process.env.GAKR_CODE_USE_COWORK_PLUGINS)) {
    Object.assign(merged, readSettingsFile(join(configDir, 'cowork_settings.json')))
  }

  cachedSettings = merged
  cachedAt = now
  return merged
}

/** Visible for tests: drop the short-lived settings cache. */
export function resetWebToolsSettingsCache(): void {
  cachedSettings = null
  cachedAt = 0
}

export function getWebToolsSettings(): WebToolsSettings {
  return readUserSettings()
}

function fromSettingsOrEnv(
  settingsValue: string | undefined,
  envName: string,
): string | undefined {
  const configured = settingsValue?.trim()
  if (configured) return configured
  const envValue = process.env[envName]?.trim()
  return envValue || undefined
}

export function getTavilyApiKey(): string | undefined {
  return fromSettingsOrEnv(getWebToolsSettings().tavilyApiKey, 'TAVILY_API_KEY')
}

export function getFirecrawlApiKey(): string | undefined {
  return fromSettingsOrEnv(
    getWebToolsSettings().firecrawlApiKey,
    'FIRECRAWL_API_KEY',
  )
}

export function getFirecrawlApiUrl(): string | undefined {
  return fromSettingsOrEnv(
    getWebToolsSettings().firecrawlApiUrl,
    'FIRECRAWL_API_URL',
  )
}

export function getExaApiKey(): string | undefined {
  return fromSettingsOrEnv(getWebToolsSettings().exaApiKey, 'EXA_API_KEY')
}

export function getBraveApiKey(): string | undefined {
  return fromSettingsOrEnv(getWebToolsSettings().braveApiKey, 'BRAVE_API_KEY')
}

export function getBingApiKey(): string | undefined {
  return fromSettingsOrEnv(getWebToolsSettings().bingApiKey, 'BING_API_KEY')
}

const DEFAULT_TAVILY_BASE_URL = 'https://api.tavily.com'
const DEFAULT_BRAVE_BASE_URL = 'https://api.search.brave.com'
const DEFAULT_BING_BASE_URL = 'https://api.bing.microsoft.com'

/** Tavily base URL from `/web-tools`, normalized without a trailing slash. */
export function getTavilyBaseUrl(): string {
  const configured = getWebToolsSettings().tavilyEndpointUrl?.trim()
  return (configured || DEFAULT_TAVILY_BASE_URL).replace(/\/+$/, '')
}

/**
 * Brave base URL. Env-only: a proxy or gateway in front of the API, or a local
 * server in tests. The hosted API is the default.
 */
export function getBraveBaseUrl(): string {
  const configured = process.env.BRAVE_API_BASE_URL?.trim()
  return (configured || DEFAULT_BRAVE_BASE_URL).replace(/\/+$/, '')
}

/** Bing base URL. Env-only, same reasoning as `getBraveBaseUrl`. */
export function getBingBaseUrl(): string {
  const configured = process.env.BING_API_BASE_URL?.trim()
  return (configured || DEFAULT_BING_BASE_URL).replace(/\/+$/, '')
}

export function getWebSearchAdapterSetting(): string | undefined {
  return getWebToolsSettings().webSearchAdapter?.trim() || undefined
}

export function getWebFetchAdapter(): 'tavily' | 'http' {
  return getWebToolsSettings().webFetchAdapter === 'http' ? 'http' : 'tavily'
}

const DEFAULT_WEB_FETCH_HTTP_TIMEOUT_MS = 60_000

export function getWebFetchHttpTimeoutMs(): number {
  const configured = getWebToolsSettings().webFetchHttpTimeoutMs
  return typeof configured === 'number' && configured > 0
    ? configured
    : DEFAULT_WEB_FETCH_HTTP_TIMEOUT_MS
}
