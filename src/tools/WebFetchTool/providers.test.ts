import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  getGakrCLIConfigHomeDirOverrideForTesting,
  setGakrCLIConfigHomeDirForTesting,
} from '../../utils/envUtils.js'
import { resetWebToolsSettingsCache } from '../webToolsConfig.js'
import {
  fetchWithConfiguredProvider,
  getConfiguredFetchProviders,
} from './providers.js'

const ENV_KEYS = [
  'EXA_API_BASE_URL',
  'LINKUP_API_BASE_URL',
  'JINA_READER_BASE_URL',
  'TAVILY_API_URL',
  'FIRECRAWL_API_URL',
  'FIRECRAWL_API_KEY',
  'TAVILY_API_KEY',
  'EXA_API_KEY',
  'JINA_API_KEY',
  'LINKUP_API_KEY',
] as const

let server: ReturnType<typeof Bun.serve>
let baseUrl: string
let tempDir: string
let previousOverride: string | undefined
const originalEnv = new Map<string, string | undefined>()
let seen: Array<{ path: string; headers: Record<string, string>; body?: any }> = []
let failPaths = new Set<string>()

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url)
  const path = url.pathname
  const headers: Record<string, string> = {}
  req.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value
  })
  const body = req.method === 'POST' ? await req.json().catch(() => undefined) : undefined
  seen.push({ path, headers, body })

  if (failPaths.has(path)) return json({ error: 'forced failure' }, 429)

  if (path === '/exa/contents') {
    return json({ results: [{ text: '# Exa page' }] })
  }
  if (path === '/linkup/v1/fetch') {
    return json({ markdown: '# Linkup page' })
  }
  if (path.startsWith('/jina/')) {
    return json({ data: { content: '# Jina page' } })
  }
  if (path === '/tavily/extract') {
    return json({ results: [{ raw_content: '# Tavily page' }] })
  }
  if (path === '/firecrawl/v2/scrape') {
    return json({ success: true, data: { markdown: '# Firecrawl page' } })
  }
  return json({ error: 'not found' }, 404)
}

function setEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

function writeSettings(settings: Record<string, unknown>): void {
  writeFileSync(join(tempDir, 'settings.json'), JSON.stringify(settings))
  resetWebToolsSettingsCache()
}

beforeAll(() => {
  server = Bun.serve({ port: 0, fetch: handler })
  baseUrl = `http://127.0.0.1:${server.port}`
})

afterAll(() => {
  server.stop(true)
})

beforeEach(() => {
  previousOverride = getGakrCLIConfigHomeDirOverrideForTesting()
  tempDir = mkdtempSync(join(tmpdir(), 'gakrcli-fetch-providers-'))
  setGakrCLIConfigHomeDirForTesting(tempDir)
  for (const key of ENV_KEYS) {
    originalEnv.set(key, process.env[key])
    delete process.env[key]
  }
  setEnv('EXA_API_BASE_URL', `${baseUrl}/exa`)
  setEnv('LINKUP_API_BASE_URL', `${baseUrl}/linkup`)
  setEnv('JINA_READER_BASE_URL', `${baseUrl}/jina`)
  setEnv('TAVILY_API_URL', `${baseUrl}/tavily`)
  writeSettings({})
  seen = []
  failPaths = new Set()
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    setEnv(key, originalEnv.get(key))
  }
  originalEnv.clear()
  setGakrCLIConfigHomeDirForTesting(previousOverride)
  resetWebToolsSettingsCache()
  rmSync(tempDir, { recursive: true, force: true })
})

describe('configured fetch providers', () => {
  test('a shared provider key enables fetch for every fetch-capable provider', () => {
    writeSettings({
      firecrawlApiKey: 'fc-key',
      firecrawlApiUrl: `${baseUrl}/firecrawl`,
      tavilyApiKey: 'tvly-key',
      exaApiKey: 'exa-key',
      jinaApiKey: 'jina-key',
      linkupApiKey: 'linkup-key',
    })
    expect(getConfiguredFetchProviders().map(provider => provider.name)).toEqual([
      'firecrawl',
      'tavily',
      'exa',
      'jina',
      'linkup',
    ])
  })

  test('picks a configured provider at random', async () => {
    writeSettings({ exaApiKey: 'exa-key', linkupApiKey: 'linkup-key' })

    const exa = await fetchWithConfiguredProvider(
      'https://example.com/page',
      undefined,
      () => 0.999,
    )
    expect(exa.result).toMatchObject({
      providerName: 'exa',
      markdown: '# Exa page',
    })
    expect(seen[0]?.path).toBe('/exa/contents')
    expect(seen[0]?.headers['x-api-key']).toBe('exa-key')
    expect(seen[0]?.body).toEqual({
      urls: ['https://example.com/page'],
      text: true,
    })

    seen = []
    const linkup = await fetchWithConfiguredProvider(
      'https://example.com/page',
      undefined,
      () => 0,
    )
    expect(linkup.result).toMatchObject({
      providerName: 'linkup',
      markdown: '# Linkup page',
    })
    expect(seen[0]?.path).toBe('/linkup/v1/fetch')
    expect(seen[0]?.headers.authorization).toBe('Bearer linkup-key')
    expect(seen[0]?.body).toEqual({
      url: 'https://example.com/page',
      includeRawContent: false,
    })
  })

  test('falls back to the next configured provider on failure', async () => {
    writeSettings({ exaApiKey: 'exa-key', linkupApiKey: 'linkup-key' })
    failPaths.add('/exa/contents')

    const outcome = await fetchWithConfiguredProvider(
      'https://example.com/page',
      undefined,
      () => 0.999,
    )

    expect(outcome.result?.providerName).toBe('linkup')
    expect(outcome.failures).toHaveLength(1)
    expect(outcome.failures[0]?.provider).toBe('exa')
    expect(outcome.failures[0]?.error.message).toContain('429')
  })

  test('Jina Reader returns markdown from its JSON response', async () => {
    writeSettings({ jinaApiKey: 'jina-key' })

    const outcome = await fetchWithConfiguredProvider(
      'https://example.com/page',
      undefined,
      () => 0.999,
    )

    expect(outcome.result).toMatchObject({
      providerName: 'jina',
      markdown: '# Jina page',
    })
    expect(seen[0]?.path).toBe('/jina/https://example.com/page')
    expect(seen[0]?.headers.authorization).toBe('Bearer jina-key')
  })

  test('Tavily and Firecrawl use their extract and scrape endpoints', async () => {
    writeSettings({ tavilyApiKey: 'tvly-key' })
    const tavily = await fetchWithConfiguredProvider(
      'https://example.com/page',
      undefined,
      () => 0.999,
    )
    expect(tavily.result).toMatchObject({
      providerName: 'tavily',
      markdown: '# Tavily page',
    })
    expect(seen[0]?.path).toBe('/tavily/extract')
    expect(seen[0]?.headers.authorization).toBe('Bearer tvly-key')

    seen = []
    writeSettings({
      firecrawlApiKey: 'fc-key',
      firecrawlApiUrl: `${baseUrl}/firecrawl`,
    })
    const firecrawl = await fetchWithConfiguredProvider(
      'https://example.com/page',
      undefined,
      () => 0.999,
    )
    expect(firecrawl.result).toMatchObject({
      providerName: 'firecrawl',
      markdown: '# Firecrawl page',
    })
    expect(seen[0]?.path).toBe('/firecrawl/v2/scrape')
  })
})
