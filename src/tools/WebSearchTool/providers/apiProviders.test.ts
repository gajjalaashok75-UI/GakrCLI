/**
 * Tests for the You.com, Jina, Mojeek and Linkup providers.
 *
 * A real HTTP server stands in for the vendor APIs, so these tests exercise
 * request building, auth headers, status handling and response parsing over
 * the actual `fetch` path. Base URLs are pointed at the server through the
 * same env knobs a gateway deployment would use.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  getGakrCLIConfigHomeDirOverrideForTesting,
  setGakrCLIConfigHomeDirForTesting,
} from '../../../utils/envUtils.js'
import { resetWebToolsSettingsCache } from '../../webToolsConfig.js'
import { runSearch } from './index.js'
import { jinaProvider } from './jina.js'
import { linkupProvider } from './linkup.js'
import { mojeekProvider } from './mojeek.js'
import { youProvider } from './you.js'

const ENV_KEYS = [
  'YOU_API_KEY',
  'YOU_API_BASE_URL',
  'JINA_API_KEY',
  'JINA_API_BASE_URL',
  'JINA_RESPOND_WITH',
  'MOJEEK_API_KEY',
  'MOJEEK_API_BASE_URL',
  'LINKUP_API_KEY',
  'LINKUP_API_BASE_URL',
  'WEB_SEARCH_PROVIDER',
  'FIRECRAWL_API_KEY',
  'TAVILY_API_KEY',
  'EXA_API_KEY',
  'BRAVE_API_KEY',
  'BING_API_KEY',
] as const

type SeenRequest = {
  path: string
  method: string
  headers: Record<string, string>
  search: Record<string, string>
  body?: any
}

let server: ReturnType<typeof Bun.serve>
let baseUrl: string
let seen: SeenRequest[] = []
let overrides: Record<string, number> = {}
let bodies: Record<string, unknown> = {}
let tempDir: string
let previousOverride: string | undefined
const originalEnv = new Map<string, string | undefined>()

const youPayload = {
  results: {
    web: [
      {
        title: 'You hit',
        url: 'https://you.example/a',
        description: 'you description',
        snippets: ['you snippet'],
      },
      { title: 'You second', url: 'https://other.example/b', description: 'second' },
    ],
  },
}

const jinaPayload = {
  code: 200,
  data: [
    {
      title: 'Jina hit',
      url: 'https://jina.example/a',
      description: 'jina description',
    },
  ],
}

const jinaObjectPayload = {
  code: 200,
  data: {
    title: 'Jina single',
    url: 'https://jina.example/single',
    content: 'a whole page of markdown content',
  },
}

const mojeekPayload = {
  response: {
    status: 'OK',
    results: [
      { title: 'Mojeek hit', url: 'https://mojeek.example/a', desc: 'mojeek description' },
    ],
  },
}

const mojeekLimitPayload = {
  response: { status: 'ERROR: Daily Limit Reached', results: [] },
}

const linkupPayload = {
  results: [
    {
      name: 'Linkup hit',
      url: 'https://linkup.example/a',
      content: 'linkup content',
      publishedAt: '2025-04-05',
    },
  ],
}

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
  const search: Record<string, string> = {}
  url.searchParams.forEach((value, key) => {
    search[key] = value
  })

  const entry: SeenRequest = { path, method: req.method, headers, search }
  if (req.method === 'POST') {
    entry.body = await req.json().catch(() => undefined)
  }
  seen.push(entry)

  const forced = Object.entries(overrides).find(([prefix]) => path.startsWith(prefix))
  if (forced) return json({ error: 'forced failure' }, forced[1])

  if (path === '/you/v1/search') return json(bodies.you ?? youPayload)
  if (path.startsWith('/jina/')) return json(bodies.jina ?? jinaPayload)
  if (path === '/mojeek/search') return json(bodies.mojeek ?? mojeekPayload)
  if (path === '/linkup/v1/search') return json(bodies.linkup ?? linkupPayload)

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
  tempDir = mkdtempSync(join(tmpdir(), 'gakrcli-api-providers-'))
  setGakrCLIConfigHomeDirForTesting(tempDir)
  for (const key of ENV_KEYS) {
    originalEnv.set(key, process.env[key])
    delete process.env[key]
  }
  setEnv('YOU_API_BASE_URL', `${baseUrl}/you`)
  setEnv('JINA_API_BASE_URL', `${baseUrl}/jina`)
  setEnv('MOJEEK_API_BASE_URL', `${baseUrl}/mojeek`)
  setEnv('LINKUP_API_BASE_URL', `${baseUrl}/linkup`)
  writeSettings({})
  seen = []
  overrides = {}
  bodies = {}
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

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

describe('configuration', () => {
  test('every provider is unconfigured without a key and skipped by auto mode', () => {
    expect(youProvider.isConfigured()).toBe(false)
    expect(jinaProvider.isConfigured()).toBe(false)
    expect(mojeekProvider.isConfigured()).toBe(false)
    expect(linkupProvider.isConfigured()).toBe(false)
  })

  test('a key saved in /web-tools settings configures the provider', () => {
    writeSettings({
      youApiKey: 'you-settings-key',
      jinaApiKey: 'jina-settings-key',
      mojeekApiKey: 'mojeek-settings-key',
      linkupApiKey: 'linkup-settings-key',
    })
    expect(youProvider.isConfigured()).toBe(true)
    expect(jinaProvider.isConfigured()).toBe(true)
    expect(mojeekProvider.isConfigured()).toBe(true)
    expect(linkupProvider.isConfigured()).toBe(true)
  })

  test('an env var configures the provider', () => {
    setEnv('YOU_API_KEY', 'you-env-key')
    expect(youProvider.isConfigured()).toBe(true)
  })

  test('calling an unconfigured provider reports the missing key', async () => {
    await expect(youProvider.search({ query: 'x' })).rejects.toThrow(/not configured/)
    await expect(jinaProvider.search({ query: 'x' })).rejects.toThrow(/not configured/)
    await expect(mojeekProvider.search({ query: 'x' })).rejects.toThrow(/not configured/)
    await expect(linkupProvider.search({ query: 'x' })).rejects.toThrow(/not configured/)
  })
})

// ---------------------------------------------------------------------------
// You.com
// ---------------------------------------------------------------------------

describe('youProvider', () => {
  beforeEach(() => {
    setEnv('YOU_API_KEY', 'you-key')
  })

  test('POSTs the query with the API key header and maps web results', async () => {
    const output = await youProvider.search({ query: 'panda', num_results: 5 })

    expect(output.providerName).toBe('you')
    expect(output.hits[0]).toMatchObject({
      title: 'You hit',
      url: 'https://you.example/a',
      description: 'you snippet',
      source: 'you.example',
    })

    const request = seen.find(r => r.path === '/you/v1/search')
    expect(request?.method).toBe('POST')
    expect(request?.headers['x-api-key']).toBe('you-key')
    expect(request?.body).toEqual({ query: 'panda', count: 5 })
  })

  test('applies domain filters to the parsed hits', async () => {
    const output = await youProvider.search({
      query: 'panda',
      allowed_domains: ['you.example'],
    })
    expect(output.hits.map(hit => hit.url)).toEqual(['https://you.example/a'])
  })

  test('a rate limit surfaces as an error carrying the status', async () => {
    overrides = { '/you': 429 }
    await expect(youProvider.search({ query: 'panda' })).rejects.toThrow(/429/)
  })

  test('an empty result set is not an error', async () => {
    bodies.you = { results: { web: [] } }
    const output = await youProvider.search({ query: 'panda' })
    expect(output.hits).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Jina
// ---------------------------------------------------------------------------

describe('jinaProvider', () => {
  beforeEach(() => {
    setEnv('JINA_API_KEY', 'jina-key')
  })

  test('sends the query in the path with a Bearer token and no-content', async () => {
    const output = await jinaProvider.search({ query: 'rust async' })

    expect(output.hits[0]).toMatchObject({
      title: 'Jina hit',
      url: 'https://jina.example/a',
      description: 'jina description',
    })

    const request = seen.find(r => r.path.startsWith('/jina/'))
    expect(request?.path).toBe('/jina/rust%20async')
    expect(request?.headers['authorization']).toBe('Bearer jina-key')
    expect(request?.headers['x-respond-with']).toBe('no-content')
    expect(request?.search.num).toBe('15')
  })

  test('accepts a single-object data payload', async () => {
    bodies.jina = jinaObjectPayload
    const output = await jinaProvider.search({ query: 'panda' })
    expect(output.hits).toHaveLength(1)
    expect(output.hits[0]).toMatchObject({
      title: 'Jina single',
      url: 'https://jina.example/single',
    })
  })

  test('JINA_RESPOND_WITH=markdown asks for full page content', async () => {
    setEnv('JINA_RESPOND_WITH', 'markdown')
    await jinaProvider.search({ query: 'panda' })
    const request = seen.find(r => r.path.startsWith('/jina/'))
    expect(request?.headers['x-respond-with']).toBe('markdown')
  })

  test('JINA_RESPOND_WITH=off sends no respond-with header', async () => {
    setEnv('JINA_RESPOND_WITH', 'off')
    await jinaProvider.search({ query: 'panda' })
    const request = seen.find(r => r.path.startsWith('/jina/'))
    expect(request?.headers['x-respond-with']).toBeUndefined()
  })

  test('a rejected key surfaces as an error carrying the status', async () => {
    overrides = { '/jina': 401 }
    await expect(jinaProvider.search({ query: 'panda' })).rejects.toThrow(/401/)
  })
})

// ---------------------------------------------------------------------------
// Mojeek
// ---------------------------------------------------------------------------

describe('mojeekProvider', () => {
  beforeEach(() => {
    setEnv('MOJEEK_API_KEY', 'mojeek-key')
  })

  test('sends api_key as a query parameter and maps results', async () => {
    const output = await mojeekProvider.search({ query: 'panda', num_results: 10 })

    expect(output.hits[0]).toMatchObject({
      title: 'Mojeek hit',
      url: 'https://mojeek.example/a',
      description: 'mojeek description',
      source: 'mojeek.example',
    })

    const request = seen.find(r => r.path === '/mojeek/search')
    expect(request?.search.q).toBe('panda')
    expect(request?.search.api_key).toBe('mojeek-key')
    expect(request?.search.fmt).toBe('json')
    expect(request?.search.t).toBe('10')
    expect(request?.headers['authorization']).toBeUndefined()
  })

  test('a daily limit reported inside a 200 response is an error', async () => {
    bodies.mojeek = mojeekLimitPayload
    await expect(mojeekProvider.search({ query: 'panda' })).rejects.toThrow(
      /Daily Limit Reached/,
    )
  })
})

// ---------------------------------------------------------------------------
// Linkup
// ---------------------------------------------------------------------------

describe('linkupProvider', () => {
  beforeEach(() => {
    setEnv('LINKUP_API_KEY', 'linkup-key')
  })

  test('requires outputType searchResults and maps the results', async () => {
    const output = await linkupProvider.search({ query: 'panda', num_results: 3 })

    expect(output.hits[0]).toMatchObject({
      title: 'Linkup hit',
      url: 'https://linkup.example/a',
      description: 'linkup content',
      published_at: '2025-04-05',
    })

    const request = seen.find(r => r.path === '/linkup/v1/search')
    expect(request?.headers['authorization']).toBe('Bearer linkup-key')
    expect(request?.body).toMatchObject({
      q: 'panda',
      depth: 'standard',
      outputType: 'searchResults',
      maxResults: 3,
    })
  })

  test('domain restrictions are sent upstream', async () => {
    await linkupProvider.search({
      query: 'panda',
      allowed_domains: ['example.com'],
      blocked_domains: undefined,
    })
    const request = seen.find(r => r.path === '/linkup/v1/search')
    expect(request?.body.includeDomains).toEqual(['example.com'])
  })

  test('a billing error surfaces with the status so fallback can trigger', async () => {
    overrides = { '/linkup': 402 }
    await expect(linkupProvider.search({ query: 'panda' })).rejects.toThrow(/402/)
  })
})

// ---------------------------------------------------------------------------
// Chain integration
// ---------------------------------------------------------------------------

describe('runSearch integration', () => {
  test('an explicitly selected provider answers with its own name', async () => {
    setEnv('LINKUP_API_KEY', 'linkup-key')
    setEnv('WEB_SEARCH_PROVIDER', 'linkup')

    const output = await runSearch({ query: 'panda' })

    expect(output.providerName).toBe('linkup')
    expect(output.hits[0]?.title).toBe('Linkup hit')
  })

  test('a failing provider falls back with a notice naming the reason', async () => {
    setEnv('YOU_API_KEY', 'you-key')
    setEnv('WEB_SEARCH_PROVIDER', 'you')
    overrides = { '/you': 429 }

    const output = await runSearch({ query: 'panda' })

    expect(output.providerName).not.toBe('you')
    expect(output.notice).toMatch(/you hit its limit/)
  })
})
