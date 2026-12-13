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
  /** Auto-mode priority for keyed providers. Unknown names are dropped on read. */
  webSearchOrder?: string[]
  tavilyApiKey?: string
  tavilyEndpointUrl?: string
  firecrawlApiKey?: string
  firecrawlApiUrl?: string
  exaApiKey?: string
  braveApiKey?: string
  bingApiKey?: string
  youApiKey?: string
  jinaApiKey?: string
  mojeekApiKey?: string
  linkupApiKey?: string
  webFetchHttpTimeoutMs?: number
  customSearchPreset?: string
  customSearchUrl?: string
  customSearchMethod?: string
  customSearchQueryParam?: string
  customSearchJsonPath?: string
  customSearchParams?: string
  customSearchHeaders?: string
  customSearchBodyTemplate?: string
  customSearchApiKey?: string
  customSearchAuthHeader?: string
  customSearchAuthScheme?: string
  customSearchTimeoutSec?: number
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

export function getYouApiKey(): string | undefined {
  return fromSettingsOrEnv(getWebToolsSettings().youApiKey, 'YOU_API_KEY')
}

export function getJinaApiKey(): string | undefined {
  return fromSettingsOrEnv(getWebToolsSettings().jinaApiKey, 'JINA_API_KEY')
}

export function getMojeekApiKey(): string | undefined {
  return fromSettingsOrEnv(getWebToolsSettings().mojeekApiKey, 'MOJEEK_API_KEY')
}

export function getLinkupApiKey(): string | undefined {
  return fromSettingsOrEnv(getWebToolsSettings().linkupApiKey, 'LINKUP_API_KEY')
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

const DEFAULT_YOU_BASE_URL = 'https://ydc-index.io'
const DEFAULT_JINA_BASE_URL = 'https://s.jina.ai'
const DEFAULT_MOJEEK_BASE_URL = 'https://api.mojeek.com'
const DEFAULT_LINKUP_BASE_URL = 'https://api.linkup.so'

function envBaseUrl(envName: string, fallback: string): string {
  const configured = process.env[envName]?.trim()
  return (configured || fallback).replace(/\/+$/, '')
}

/** You.com base URL. Env-only, same reasoning as `getBraveBaseUrl`. */
export function getYouBaseUrl(): string {
  return envBaseUrl('YOU_API_BASE_URL', DEFAULT_YOU_BASE_URL)
}

/** Jina base URL. Env-only, same reasoning as `getBraveBaseUrl`. */
export function getJinaBaseUrl(): string {
  return envBaseUrl('JINA_API_BASE_URL', DEFAULT_JINA_BASE_URL)
}

/** Mojeek base URL. Env-only, same reasoning as `getBraveBaseUrl`. */
export function getMojeekBaseUrl(): string {
  return envBaseUrl('MOJEEK_API_BASE_URL', DEFAULT_MOJEEK_BASE_URL)
}

/** Linkup base URL. Env-only, same reasoning as `getBraveBaseUrl`. */
export function getLinkupBaseUrl(): string {
  return envBaseUrl('LINKUP_API_BASE_URL', DEFAULT_LINKUP_BASE_URL)
}

const JINA_RESPOND_WITH_VALUES = new Set([
  'no-content',
  'markdown',
  'text',
  'html',
  'screenshot',
])

/**
 * Jina `X-Respond-With` header. Defaults to `no-content`, which returns
 * titles, URLs and snippets without fetching every page — much faster and
 * cheaper. Set `JINA_RESPOND_WITH=markdown` (or `text`/`html`) when full page
 * content is wanted, or `JINA_RESPOND_WITH=off` to send no header at all.
 */
export function getJinaRespondWith(): string | undefined {
  const configured = process.env.JINA_RESPOND_WITH?.trim().toLowerCase()
  if (!configured) return 'no-content'
  if (configured === 'off' || configured === 'none' || configured === 'default') {
    return undefined
  }
  return JINA_RESPOND_WITH_VALUES.has(configured) ? configured : 'no-content'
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

// ---------------------------------------------------------------------------
// Auto-mode provider priority
// ---------------------------------------------------------------------------

/**
 * Default priority for keyed providers in auto mode. Keyless backends always
 * run after these, so they are not part of the order.
 *
 * A saved `webSearchOrder` is a preference, not a source of truth: names that
 * are not in this list are dropped, and names this list adds later (a new
 * provider) are appended, so an old settings file never hides a new backend.
 */
export const DEFAULT_WEB_SEARCH_ORDER: readonly string[] = [
  'firecrawl',
  'tavily',
  'exa',
  'you',
  'jina',
  'brave',
  'bing',
  'mojeek',
  'linkup',
]

/** Drop unknown, duplicate and malformed entries from a saved order. */
export function sanitizeWebSearchOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const known = new Set(DEFAULT_WEB_SEARCH_ORDER)
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const name = entry.trim().toLowerCase()
    if (!known.has(name) || seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}

/** Saved order, with every known provider that is missing appended. */
export function getWebSearchOrder(): string[] {
  const saved = sanitizeWebSearchOrder(getWebToolsSettings().webSearchOrder)
  return [
    ...saved,
    ...DEFAULT_WEB_SEARCH_ORDER.filter(name => !saved.includes(name)),
  ]
}

/**
 * Move `name` one slot up (-1) or down (+1). Returns the input unchanged when
 * the name is absent or already at the end it is moving toward.
 */
export function moveWebSearchOrder(
  order: readonly string[],
  name: string,
  direction: -1 | 1,
): string[] {
  const index = order.indexOf(name)
  if (index === -1) return [...order]
  const target = index + direction
  if (target < 0 || target >= order.length) return [...order]
  const next = [...order]
  next.splice(index, 1)
  next.splice(target, 0, name)
  return next
}

// ---------------------------------------------------------------------------
// Custom search endpoint
// ---------------------------------------------------------------------------

/**
 * Raw custom-search configuration, settings first and env second.
 *
 * `authHeader` and `authScheme` keep an empty string when the environment
 * variable is set to "": `WEB_AUTH_HEADER=""` is the documented opt-out from
 * sending any auth header, which is different from "not set".
 */
export interface CustomSearchSettings {
  preset?: string
  url?: string
  method?: string
  queryParam?: string
  jsonPath?: string
  params?: string
  headers?: string
  bodyTemplate?: string
  apiKey?: string
  authHeader?: string
  authScheme?: string
  timeoutSec?: number
  maxBodyKb?: number
  allowHttp: boolean
  allowPrivate: boolean
  allowArbitraryHeaders: boolean
}

function settingsOrEnv(
  settingsValue: string | undefined,
  envName: string,
  keepEmpty = false,
): string | undefined {
  if (settingsValue !== undefined) {
    const configured = settingsValue.trim()
    // A configured empty string is only meaningful where "" is a value
    // (`WEB_AUTH_HEADER=""` disables auth) — elsewhere it means "not set".
    if (configured !== '' || keepEmpty) return configured
  }
  const envValue = process.env[envName]
  if (envValue === undefined) return undefined
  const trimmed = envValue.trim()
  if (trimmed === '') return keepEmpty ? '' : undefined
  return trimmed
}

function positiveNumber(value: string | number | undefined): number | undefined {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

export function getCustomSearchSettings(): CustomSearchSettings {
  const s = getWebToolsSettings()
  return {
    preset: settingsOrEnv(s.customSearchPreset, 'WEB_PROVIDER'),
    url:
      s.customSearchUrl?.trim() ||
      settingsOrEnv(undefined, 'WEB_URL_TEMPLATE') ||
      settingsOrEnv(undefined, 'WEB_SEARCH_API'),
    method: settingsOrEnv(s.customSearchMethod, 'WEB_METHOD'),
    queryParam: settingsOrEnv(s.customSearchQueryParam, 'WEB_QUERY_PARAM'),
    jsonPath: settingsOrEnv(s.customSearchJsonPath, 'WEB_JSON_PATH'),
    params: settingsOrEnv(s.customSearchParams, 'WEB_PARAMS'),
    headers: settingsOrEnv(s.customSearchHeaders, 'WEB_HEADERS'),
    bodyTemplate: settingsOrEnv(s.customSearchBodyTemplate, 'WEB_BODY_TEMPLATE'),
    apiKey: settingsOrEnv(s.customSearchApiKey, 'WEB_KEY'),
    authHeader: settingsOrEnv(s.customSearchAuthHeader, 'WEB_AUTH_HEADER', true),
    authScheme: settingsOrEnv(s.customSearchAuthScheme, 'WEB_AUTH_SCHEME', true),
    timeoutSec: positiveNumber(
      s.customSearchTimeoutSec ?? process.env.WEB_CUSTOM_TIMEOUT_SEC,
    ),
    maxBodyKb: positiveNumber(process.env.WEB_CUSTOM_MAX_BODY_KB),
    allowHttp: isEnvTruthy(process.env.WEB_CUSTOM_ALLOW_HTTP),
    allowPrivate: isEnvTruthy(process.env.WEB_CUSTOM_ALLOW_PRIVATE),
    allowArbitraryHeaders: isEnvTruthy(
      process.env.WEB_CUSTOM_ALLOW_ARBITRARY_HEADERS,
    ),
  }
}
