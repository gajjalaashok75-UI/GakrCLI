import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  getGakrCLIConfigHomeDirOverrideForTesting,
  setGakrCLIConfigHomeDirForTesting,
} from '../utils/envUtils.js'
import {
  DEFAULT_WEB_SEARCH_ORDER,
  getBraveApiKey,
  getTavilyApiKey,
  getTavilyBaseUrl,
  getWebSearchOrder,
  moveWebSearchOrder,
  sanitizeWebSearchOrder,
  getWebFetchAdapter,
  getWebFetchHttpTimeoutMs,
  getWebSearchAdapterSetting,
  resetWebToolsSettingsCache,
} from './webToolsConfig.js'

const ENV_KEYS = ['TAVILY_API_KEY', 'BRAVE_API_KEY'] as const

let tempDir: string
let previousOverride: string | undefined
const originalEnv = new Map<string, string | undefined>()

function writeSettings(settings: Record<string, unknown>): void {
  writeFileSync(join(tempDir, 'settings.json'), JSON.stringify(settings))
  resetWebToolsSettingsCache()
}

beforeEach(() => {
  previousOverride = getGakrCLIConfigHomeDirOverrideForTesting()
  tempDir = mkdtempSync(join(tmpdir(), 'gakrcli-web-tools-test-'))
  setGakrCLIConfigHomeDirForTesting(tempDir)
  for (const key of ENV_KEYS) {
    originalEnv.set(key, process.env[key])
    delete process.env[key]
  }
  resetWebToolsSettingsCache()
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = originalEnv.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  originalEnv.clear()
  setGakrCLIConfigHomeDirForTesting(previousOverride)
  resetWebToolsSettingsCache()
  rmSync(tempDir, { recursive: true, force: true })
})

describe('web tool API keys', () => {
  test('fall back to environment variables', () => {
    process.env.TAVILY_API_KEY = 'tvly-env'
    resetWebToolsSettingsCache()
    expect(getTavilyApiKey()).toBe('tvly-env')
  })

  test('prefer the value configured in /web-tools', () => {
    process.env.TAVILY_API_KEY = 'tvly-env'
    writeSettings({ tavilyApiKey: 'tvly-panel' })
    expect(getTavilyApiKey()).toBe('tvly-panel')
  })

  test('are undefined when neither the panel nor the env sets them', () => {
    expect(getBraveApiKey()).toBeUndefined()
  })

  test('pick up a change written by the panel after the cache is refreshed', () => {
    expect(getTavilyApiKey()).toBeUndefined()
    writeSettings({ tavilyApiKey: 'tvly-new' })
    expect(getTavilyApiKey()).toBe('tvly-new')
  })
})

describe('tavily endpoint', () => {
  test('defaults to the hosted API', () => {
    expect(getTavilyBaseUrl()).toBe('https://api.tavily.com')
  })

  test('normalizes a configured endpoint', () => {
    writeSettings({ tavilyEndpointUrl: 'https://tavily.internal/proxy/' })
    expect(getTavilyBaseUrl()).toBe('https://tavily.internal/proxy')
  })
})

describe('adapter selection', () => {
  test('search adapter defaults to unset (auto chain)', () => {
    expect(getWebSearchAdapterSetting()).toBeUndefined()
  })

  test('search adapter is read from the panel', () => {
    writeSettings({ webSearchAdapter: 'duckduckgo' })
    expect(getWebSearchAdapterSetting()).toBe('duckduckgo')
  })

  test('fetch adapter defaults to tavily and honors http', () => {
    expect(getWebFetchAdapter()).toBe('tavily')
    writeSettings({ webFetchAdapter: 'http' })
    expect(getWebFetchAdapter()).toBe('http')
  })

  test('fetch HTTP timeout defaults to 60s and honors the panel value', () => {
    expect(getWebFetchHttpTimeoutMs()).toBe(60_000)
    writeSettings({ webFetchHttpTimeoutMs: 12_345 })
    expect(getWebFetchHttpTimeoutMs()).toBe(12_345)
  })

  test('invalid timeout values fall back to the default', () => {
    writeSettings({ webFetchHttpTimeoutMs: -5 })
    expect(getWebFetchHttpTimeoutMs()).toBe(60_000)
  })
})

describe('provider priority order', () => {
  test('defaults to the built-in order when nothing is saved', () => {
    expect(getWebSearchOrder()).toEqual([...DEFAULT_WEB_SEARCH_ORDER])
  })

  test('reads a saved order from the panel', () => {
    writeSettings({ webSearchOrder: ['tavily', 'brave', 'exa'] })
    expect(getWebSearchOrder()).toEqual([
      'tavily',
      'brave',
      'exa',
      'firecrawl',
      'you',
      'jina',
      'bing',
      'mojeek',
      'linkup',
    ])
  })

  test('drops unknown, duplicate and malformed entries', () => {
    expect(
      sanitizeWebSearchOrder(['tavily', 'nope', 'TAVILY', ' tavily ', 7, null, 'brave']),
    ).toEqual(['tavily', 'brave'])
    expect(sanitizeWebSearchOrder('tavily')).toEqual([])
    expect(sanitizeWebSearchOrder(undefined)).toEqual([])
  })

  test('appends providers added after the order was saved', () => {
    writeSettings({ webSearchOrder: ['brave', 'tavily'] })
    const order = getWebSearchOrder()
    expect(order.slice(0, 2)).toEqual(['brave', 'tavily'])
    expect(order).toContain('linkup')
    expect(order).toHaveLength(DEFAULT_WEB_SEARCH_ORDER.length)
  })

  test('a saved order naming only unknown providers falls back to the default', () => {
    writeSettings({ webSearchOrder: ['gone', 'removed'] })
    expect(getWebSearchOrder()).toEqual([...DEFAULT_WEB_SEARCH_ORDER])
  })

  test('moveWebSearchOrder moves a provider up and down', () => {
    const order = ['a', 'b', 'c']
    expect(moveWebSearchOrder(order, 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(moveWebSearchOrder(order, 'b', 1)).toEqual(['a', 'c', 'b'])
  })

  test('moveWebSearchOrder leaves the order alone at the edges and for unknown names', () => {
    const order = ['a', 'b', 'c']
    expect(moveWebSearchOrder(order, 'a', -1)).toEqual(['a', 'b', 'c'])
    expect(moveWebSearchOrder(order, 'c', 1)).toEqual(['a', 'b', 'c'])
    expect(moveWebSearchOrder(order, 'zzz', 1)).toEqual(['a', 'b', 'c'])
  })

  test('moveWebSearchOrder does not mutate its input', () => {
    const order = ['a', 'b']
    moveWebSearchOrder(order, 'a', 1)
    expect(order).toEqual(['a', 'b'])
  })
})
