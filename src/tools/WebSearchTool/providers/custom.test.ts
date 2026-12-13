/**
 * Tests for the custom search endpoint provider.
 *
 * Request construction, guardrails and response extraction are unit-tested
 * directly. A real HTTP server covers the fetch path: methods, auth headers,
 * retries, status handling and non-JSON responses.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  getGakrCLIConfigHomeDirOverrideForTesting,
  setGakrCLIConfigHomeDirForTesting,
} from '../../../utils/envUtils.js'
import {
  getCustomSearchSettings,
  resetWebToolsSettingsCache,
} from '../../webToolsConfig.js'
import {
  buildAuthHeaders,
  buildCustomSearchRequest,
  buildPinnedLookup,
  customProvider,
  extractHits,
  isPrivateHostname,
  parseHeaderString,
  resetCustomSearchAuditForTesting,
  resolveCustomSearchConfig,
  resolvePinnedAddress,
  resolveRedirectTarget,
  setCustomSearchTransportForTesting,
  validateCustomSearchUrl,
  type ResolvedCustomSearchConfig,
} from './custom.js'

const ENV_KEYS = [
  'WEB_PROVIDER',
  'WEB_SEARCH_API',
  'WEB_URL_TEMPLATE',
  'WEB_METHOD',
  'WEB_QUERY_PARAM',
  'WEB_JSON_PATH',
  'WEB_PARAMS',
  'WEB_HEADERS',
  'WEB_BODY_TEMPLATE',
  'WEB_KEY',
  'WEB_AUTH_HEADER',
  'WEB_AUTH_SCHEME',
  'WEB_CUSTOM_TIMEOUT_SEC',
  'WEB_CUSTOM_MAX_BODY_KB',
  'WEB_CUSTOM_ALLOW_HTTP',
  'WEB_CUSTOM_ALLOW_PRIVATE',
  'WEB_CUSTOM_ALLOW_ARBITRARY_HEADERS',
] as const

let server: ReturnType<typeof Bun.serve>
let baseUrl: string
let tempDir: string
let previousOverride: string | undefined
const originalEnv = new Map<string, string | undefined>()

type Seen = {
  method: string
  path: string
  search: Record<string, string>
  headers: Record<string, string>
  body?: string
}

let seen: Seen[] = []
let flakyAttempts = 0
let crossServer: ReturnType<typeof Bun.serve>
let crossBaseUrl: string
let seenCross: Seen[] = []

function writeSettings(settings: Record<string, unknown>): void {
  writeFileSync(join(tempDir, 'settings.json'), JSON.stringify(settings))
  resetWebToolsSettingsCache()
}

function clearEnv(): void {
  for (const key of ENV_KEYS) delete process.env[key]
}

function config(
  overrides: Partial<ResolvedCustomSearchConfig> = {},
): ResolvedCustomSearchConfig {
  return {
    urlTemplate: 'https://search.example.com/search',
    queryParam: 'q',
    method: 'GET',
    params: {},
    headers: {},
    timeoutSec: 5,
    maxBodyKb: 300,
    allowHttp: false,
    allowPrivate: false,
    allowArbitraryHeaders: false,
    ...overrides,
  }
}

async function handler(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const body = request.method === 'POST' ? await request.text() : undefined
  const headers: Record<string, string> = {}
  request.headers.forEach((value, key) => {
    headers[key] = value
  })
  seen.push({
    method: request.method,
    path: url.pathname,
    search: Object.fromEntries(url.searchParams.entries()),
    headers,
    body,
  })

  switch (url.pathname) {
    case '/ok':
      return Response.json({
        results: [
          { title: 'Custom hit', url: 'https://hit.example/a', description: 'first' },
          { title: 'Second hit', url: 'https://blocked.example/b', description: 'second' },
        ],
      })
    case '/nested':
      return Response.json({
        payload: { entries: [{ name: 'Nested', link: 'https://hit.example/n' }] },
      })
    case '/flaky':
      flakyAttempts += 1
      if (flakyAttempts === 1) {
        return new Response('upstream exploded', { status: 503 })
      }
      return Response.json({ results: [{ title: 'Recovered', url: 'https://hit.example/r' }] })
    case '/missing':
      return new Response('no such endpoint', { status: 404 })
    case '/html':
      return new Response('<html>not json</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })
    case '/redir-same':
      return new Response(null, { status: 302, headers: { location: '/ok' } })
    case '/redir-cross':
      return new Response(null, {
        status: 302,
        headers: { location: `${crossBaseUrl}/cross` },
      })
    case '/redir-loop':
      return new Response(null, { status: 302, headers: { location: '/redir-loop' } })
    case '/redir-host':
      return new Response(null, {
        status: 302,
        headers: { location: `http://second.test:${new URL(request.url).port}/ok` },
      })
    case '/hang':
      return await new Promise<Response>(() => {})
    case '/huge':
      return new Response('x'.repeat(6_000_000), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    case '/leak':
      return new Response('upstream rejected api_key=sk-secret-123 for this query', {
        status: 500,
      })
    default:
      return new Response('unexpected path', { status: 500 })
  }
}

beforeAll(() => {
  crossServer = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const headers: Record<string, string> = {}
      request.headers.forEach((value, key) => {
        headers[key] = value
      })
      seenCross.push({
        method: request.method,
        path: url.pathname,
        search: Object.fromEntries(url.searchParams.entries()),
        headers,
      })
      return Response.json({
        results: [{ title: 'Cross hit', url: 'https://hit.example/cross' }],
      })
    },
  })
  crossBaseUrl = `http://127.0.0.1:${crossServer.port}`
  server = Bun.serve({ port: 0, fetch: handler })
  baseUrl = `http://127.0.0.1:${server.port}`
})

afterAll(() => {
  server.stop(true)
  crossServer.stop(true)
})

beforeEach(() => {
  previousOverride = getGakrCLIConfigHomeDirOverrideForTesting()
  tempDir = mkdtempSync(join(tmpdir(), 'gakrcli-custom-search-'))
  setGakrCLIConfigHomeDirForTesting(tempDir)
  for (const key of ENV_KEYS) {
    originalEnv.set(key, process.env[key])
  }
  clearEnv()
  resetWebToolsSettingsCache()
  resetCustomSearchAuditForTesting()
  setCustomSearchTransportForTesting({})
  seen = []
  seenCross = []
  flakyAttempts = 0
  writeSettings({})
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

// ---------------------------------------------------------------------------
// Response extraction
// ---------------------------------------------------------------------------

describe('extractHits', () => {
  test('reads a results array', () => {
    const hits = extractHits({ results: [{ title: 'T', url: 'https://ex.com' }] })
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ title: 'T', url: 'https://ex.com', source: 'ex.com' })
  })

  test('reads items, data, organic_results and a bare array', () => {
    expect(extractHits({ items: [{ title: 'T', link: 'https://ex.com' }] })[0]?.url).toBe(
      'https://ex.com',
    )
    expect(extractHits({ data: [{ title: 'T', url: 'https://ex.com' }] })).toHaveLength(1)
    expect(
      extractHits({ organic_results: [{ title: 'T', link: 'https://ex.com' }] }),
    ).toHaveLength(1)
    expect(extractHits([{ title: 'T', url: 'https://ex.com' }])).toHaveLength(1)
  })

  test('unwraps a nested wrapper object', () => {
    const hits = extractHits({ web: { results: [{ title: 'T', url: 'https://ex.com' }] } })
    expect(hits).toHaveLength(1)
  })

  test('honours an explicit dotted json path', () => {
    const hits = extractHits(
      { response: { payload: [{ title: 'T', url: 'https://ex.com' }] } },
      'response.payload',
    )
    expect(hits).toHaveLength(1)
  })

  test('drops nodes without a title or url', () => {
    const hits = extractHits({
      results: [{ title: 'Valid', url: 'https://ex.com' }, { description: 'nothing' }],
    })
    expect(hits).toHaveLength(1)
  })

  test('drops nodes that have a title but no url', () => {
    const hits = extractHits({
      results: [{ title: 'No link', description: 'orphan' }, { title: 'Ok', url: 'https://ex.com' }],
    })
    expect(hits.map(hit => hit.title)).toEqual(['No link', 'Ok'])
  })

  test('returns nothing for empty, null or primitive payloads', () => {
    expect(extractHits({})).toHaveLength(0)
    expect(extractHits(null)).toHaveLength(0)
    expect(extractHits({ status: 'ok', count: 3 })).toHaveLength(0)
    expect(extractHits('nope')).toHaveLength(0)
  })

  test('truncates very long descriptions', () => {
    const hits = extractHits({
      results: [{ title: 'T', url: 'https://ex.com', description: 'x'.repeat(900) }],
    })
    expect(hits[0]!.description!.length).toBeLessThanOrEqual(400)
  })
})

// ---------------------------------------------------------------------------
// SSRF guard
// ---------------------------------------------------------------------------

const hostOf = (url: string) => new URL(url).hostname

describe('isPrivateHostname — IPv4', () => {
  test('blocks localhost', () => {
    expect(isPrivateHostname('localhost')).toBe(true)
    expect(isPrivateHostname('LOCALHOST')).toBe(true)
  })

  test('blocks loopback in short, numeric, hex and octal spellings', () => {
    expect(isPrivateHostname(hostOf('http://127.0.0.1/'))).toBe(true)
    expect(isPrivateHostname(hostOf('http://127.1/'))).toBe(true)
    expect(isPrivateHostname(hostOf('http://2130706433/'))).toBe(true)
    expect(isPrivateHostname(hostOf('http://0x7f000001/'))).toBe(true)
    expect(isPrivateHostname(hostOf('http://0177.0.0.1/'))).toBe(true)
  })

  test('blocks RFC1918, link-local, CGNAT and 0.0.0.0/8', () => {
    for (const ip of [
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '100.127.255.255',
      '0.0.0.0',
      '0.1.2.3',
    ]) {
      expect(isPrivateHostname(ip), ip).toBe(true)
    }
  })

  test('allows public addresses just outside the blocked ranges', () => {
    for (const ip of [
      '8.8.8.8',
      '172.15.0.1',
      '172.32.0.1',
      '100.63.255.255',
      '100.128.0.0',
    ]) {
      expect(isPrivateHostname(ip), ip).toBe(false)
    }
    expect(isPrivateHostname('example.com')).toBe(false)
  })
})

describe('isPrivateHostname — IPv6', () => {
  test('blocks loopback and unspecified', () => {
    expect(isPrivateHostname(hostOf('http://[::1]/'))).toBe(true)
    expect(isPrivateHostname(hostOf('http://[::]/'))).toBe(true)
  })

  test('blocks IPv4-mapped addresses that point at private IPv4', () => {
    expect(isPrivateHostname(hostOf('http://[::ffff:127.0.0.1]/'))).toBe(true)
    expect(isPrivateHostname(hostOf('http://[::ffff:7f00:1]/'))).toBe(true)
    expect(isPrivateHostname(hostOf('http://[::ffff:169.254.169.254]/'))).toBe(true)
    expect(isPrivateHostname(hostOf('http://[::ffff:10.0.0.1]/'))).toBe(true)
    expect(isPrivateHostname(hostOf('http://[::ffff:8.8.8.8]/'))).toBe(false)
  })

  test('blocks unique-local and link-local ranges', () => {
    expect(isPrivateHostname(hostOf('http://[fc00::1]/'))).toBe(true)
    expect(isPrivateHostname(hostOf('http://[fd12:3456:789a::1]/'))).toBe(true)
    expect(isPrivateHostname(hostOf('http://[fe80::1]/'))).toBe(true)
    expect(isPrivateHostname(hostOf('http://[febf::1]/'))).toBe(true)
  })

  test('allows public IPv6 and ignores malformed input', () => {
    expect(isPrivateHostname(hostOf('http://[2001:4860:4860::8888]/'))).toBe(false)
    expect(isPrivateHostname('not:an:ipv6')).toBe(false)
  })
})

describe('isPrivateHostname — hardening', () => {
  test('a trailing dot does not bypass the check', () => {
    expect(isPrivateHostname('localhost.')).toBe(true)
    expect(isPrivateHostname('127.0.0.1.')).toBe(true)
    expect(isPrivateHostname('LOCALHOST.')).toBe(true)
  })

  test('multicast, reserved and benchmarking ranges are blocked', () => {
    for (const ip of ['224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255', '192.0.0.1', '198.18.0.1', '198.19.255.255']) {
      expect(isPrivateHostname(ip), ip).toBe(true)
    }
    expect(isPrivateHostname('198.20.0.1')).toBe(false)
  })
})

describe('validateCustomSearchUrl', () => {
  test('rejects credentials embedded in the URL', () => {
    expect(() =>
      validateCustomSearchUrl('https://user:secret@search.example.com/search', {
        allowHttp: false,
        allowPrivate: false,
      }),
    ).toThrow(/must not embed credentials/)
  })

  test('rejects plain http unless explicitly allowed', () => {
    expect(() =>
      validateCustomSearchUrl('http://search.example.com/search', {
        allowHttp: false,
        allowPrivate: false,
      }),
    ).toThrow(/must use https/)
    expect(() =>
      validateCustomSearchUrl('http://search.example.com/search', {
        allowHttp: true,
        allowPrivate: false,
      }),
    ).not.toThrow()
  })

  test('rejects private targets unless explicitly allowed', () => {
    expect(() =>
      validateCustomSearchUrl('https://127.0.0.1/search', {
        allowHttp: false,
        allowPrivate: false,
      }),
    ).toThrow(/private or reserved address/)
    expect(() =>
      validateCustomSearchUrl('https://127.0.0.1/search', {
        allowHttp: false,
        allowPrivate: true,
      }),
    ).not.toThrow()
  })

  test('reports an unparseable URL', () => {
    expect(() =>
      validateCustomSearchUrl('not a url', { allowHttp: true, allowPrivate: true }),
    ).toThrow(/not a valid URL/)
  })
})

// ---------------------------------------------------------------------------
// Request construction
// ---------------------------------------------------------------------------

describe('resolveRedirectTarget', () => {
  const strict = { allowHttp: false, allowPrivate: false }

  test('resolves a relative target against the current URL', () => {
    expect(
      resolveRedirectTarget('https://search.example.com/s?q=1', '/v2/search', strict).toString(),
    ).toBe('https://search.example.com/v2/search')
  })

  test('refuses a downgrade to plain http', () => {
    expect(() =>
      resolveRedirectTarget('https://search.example.com/s', 'http://search.example.com/s', strict),
    ).toThrow(/must use https/)
  })

  test('refuses a redirect to a private or metadata address', () => {
    for (const location of [
      'http://169.254.169.254/latest/meta-data/',
      'https://169.254.169.254/latest/meta-data/',
      'https://127.0.0.1/admin',
      'https://10.1.2.3/search',
      'https://[::1]/search',
    ]) {
      expect(() =>
        resolveRedirectTarget('https://search.example.com/s', location, strict),
      ).toThrow(/must use https|private or reserved address/)
    }
  })

  test('refuses a non-http scheme even when plain http is allowed', () => {
    expect(() =>
      resolveRedirectTarget('https://search.example.com/s', 'javascript:alert(1)', {
        allowHttp: true,
        allowPrivate: true,
      }),
    ).toThrow(/must use http/)
    expect(() =>
      resolveRedirectTarget('https://search.example.com/s', 'file:///etc/passwd', {
        allowHttp: true,
        allowPrivate: true,
      }),
    ).toThrow(/must use http/)
  })

  test('reports an unparseable Location header', () => {
    expect(() =>
      resolveRedirectTarget('https://search.example.com/s', 'http://[broken', strict),
    ).toThrow(/invalid Location/)
  })
})

describe('resolvePinnedAddress', () => {
  const url = (value: string) => new URL(value)

  test('rejects a public hostname that resolves to a private address', async () => {
    await expect(
      resolvePinnedAddress(url('https://search.example.com/s'), { allowPrivate: false }, async () => [
        '93.184.216.34',
        '10.0.0.5',
      ]),
    ).rejects.toThrow(/resolves to a private or reserved address \(10\.0\.0\.5\)/)
  })

  test('pins the first public answer and its address family', async () => {
    await expect(
      resolvePinnedAddress(url('https://search.example.com/s'), { allowPrivate: false }, async () => [
        '93.184.216.34',
        '2606:4700:4700::1111',
      ]),
    ).resolves.toEqual({ address: '93.184.216.34', family: 4 })

    await expect(
      resolvePinnedAddress(url('https://v6.example.com/s'), { allowPrivate: false }, async () => [
        '2606:4700:4700::1111',
      ]),
    ).resolves.toEqual({ address: '2606:4700:4700::1111', family: 6 })
  })

  test('reports a hostname that does not resolve', async () => {
    await expect(
      resolvePinnedAddress(url('https://nope.example.com/s'), { allowPrivate: false }, async () => {
        throw new Error('ENOTFOUND')
      }),
    ).rejects.toThrow(/could not be resolved/)

    await expect(
      resolvePinnedAddress(url('https://empty.example.com/s'), { allowPrivate: false }, async () => []),
    ).rejects.toThrow(/resolved to no addresses/)
  })

  test('pins an IP literal without resolving it', async () => {
    let called = false
    const resolve = async () => {
      called = true
      return ['93.184.216.34']
    }
    await expect(
      resolvePinnedAddress(url('https://93.184.216.34/s'), { allowPrivate: false }, resolve),
    ).resolves.toEqual({ address: '93.184.216.34', family: 4 })
    await expect(
      resolvePinnedAddress(url('https://[2606:4700:4700::1111]/s'), { allowPrivate: false }, resolve),
    ).resolves.toEqual({ address: '2606:4700:4700::1111', family: 6 })
    expect(called).toBe(false)
  })

  test('still blocks a private IP literal when private addresses are allowed', async () => {
    await expect(
      resolvePinnedAddress(url('http://127.0.0.1/s'), { allowPrivate: true }, async () => []),
    ).resolves.toEqual({ address: '127.0.0.1', family: 4 })
    await expect(
      resolvePinnedAddress(url('http://127.0.0.1/s'), { allowPrivate: false }, async () => []),
    ).rejects.toThrow(/private or reserved address/)
  })

  test('allows a private answer when the operator opted in', async () => {
    await expect(
      resolvePinnedAddress(url('https://search.internal/s'), { allowPrivate: true }, async () => [
        '10.0.0.5',
      ]),
    ).resolves.toEqual({ address: '10.0.0.5', family: 4 })
  })
})

describe('buildCustomSearchRequest', () => {
  test('GET puts the query in the configured parameter', () => {
    const { url, init } = buildCustomSearchRequest(config(), 'rust async')
    expect(init.method).toBe('GET')
    expect(new URL(url).searchParams.get('q')).toBe('rust async')
    expect((init.headers as Record<string, string>).Accept).toBe('application/json')
  })

  test('GET replaces {query} in the path and adds static params', () => {
    const { url } = buildCustomSearchRequest(
      config({
        urlTemplate: 'https://search.example.com/find/{query}',
        params: { language: 'en' },
      }),
      'panda',
    )
    expect(new URL(url).pathname).toBe('/find/panda')
    expect(new URL(url).searchParams.get('language')).toBe('en')
    expect(new URL(url).searchParams.get('q')).toBeNull()
  })

  test('POST sends a body template with the raw query', () => {
    const { init } = buildCustomSearchRequest(
      config({
        method: 'POST',
        bodyTemplate: '{"text":"{query}","limit":5}',
      }),
      'a "quoted" query',
    )
    expect(JSON.parse(init.body as string)).toEqual({ text: 'a "quoted" query', limit: 5 })
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
  })

  test('POST keeps non-JSON templates raw', () => {
    const { init } = buildCustomSearchRequest(
      config({ method: 'POST', bodyTemplate: 'q={query}&limit=5' }),
      'a "quoted" query',
    )
    expect(init.body).toBe('q=a "quoted" query&limit=5')
  })

  test('POST without a template sends the query under the query parameter', () => {
    const { init } = buildCustomSearchRequest(config({ method: 'POST' }), 'panda')
    expect(JSON.parse(init.body as string)).toEqual({ q: 'panda' })
  })

  test('POST rejects bodies over the size limit', () => {
    expect(() =>
      buildCustomSearchRequest(
        config({ method: 'POST', bodyTemplate: '{query}', maxBodyKb: 1 }),
        'x'.repeat(2048),
      ),
    ).toThrow(/over the 1024-byte limit/)
  })

  test('searxng preset requires a URL', () => {
    const resolved = resolveCustomSearchConfig({
      preset: 'searxng',
      allowHttp: false,
      allowPrivate: false,
      allowArbitraryHeaders: false,
    })
    expect(() => buildCustomSearchRequest(resolved, 'q')).toThrow(/SearXNG needs the URL/)
  })

  test('serpapi preset sends the key as ?api_key= and no auth header', () => {
    const resolved = resolveCustomSearchConfig({
      preset: 'serpapi',
      apiKey: 'sk-serp',
      allowHttp: false,
      allowPrivate: false,
      allowArbitraryHeaders: false,
    })
    const { url, init } = buildCustomSearchRequest(resolved, 'panda')
    expect(url.startsWith('https://serpapi.com/search.json')).toBe(true)
    expect(new URL(url).searchParams.get('api_key')).toBe('sk-serp')
    expect(new URL(url).searchParams.get('q')).toBe('panda')
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined()
  })

  test('serpapi preset without a key fails with a useful message', () => {
    const resolved = resolveCustomSearchConfig({
      preset: 'serpapi',
      allowHttp: false,
      allowPrivate: false,
      allowArbitraryHeaders: false,
    })
    expect(() => buildCustomSearchRequest(resolved, 'q')).toThrow(/needs an API key/)
  })

  test('an unknown preset is rejected', () => {
    expect(() =>
      resolveCustomSearchConfig({
        preset: 'yahoo',
        allowHttp: false,
        allowPrivate: false,
        allowArbitraryHeaders: false,
      }),
    ).toThrow(/Unknown custom search preset "yahoo"/)
  })

  test('an unsupported method is rejected', () => {
    expect(() =>
      resolveCustomSearchConfig({
        url: 'https://search.example.com/search',
        method: 'PUT',
        allowHttp: false,
        allowPrivate: false,
        allowArbitraryHeaders: false,
      }),
    ).toThrow(/method must be GET or POST/)
  })

  test('malformed params JSON is rejected', () => {
    expect(() =>
      resolveCustomSearchConfig({
        url: 'https://search.example.com/search',
        params: '{not json}',
        allowHttp: false,
        allowPrivate: false,
        allowArbitraryHeaders: false,
      }),
    ).toThrow(/must be a JSON object/)
    expect(() =>
      resolveCustomSearchConfig({
        url: 'https://search.example.com/search',
        params: '["a"]',
        allowHttp: false,
        allowPrivate: false,
        allowArbitraryHeaders: false,
      }),
    ).toThrow(/must be a JSON object/)
  })

  test('clamps the timeout into 1..300 seconds', () => {
    const base = { url: 'https://search.example.com/search', allowHttp: false, allowPrivate: false, allowArbitraryHeaders: false }
    expect(resolveCustomSearchConfig({ ...base, timeoutSec: 100_000 }).timeoutSec).toBe(300)
    expect(resolveCustomSearchConfig({ ...base, timeoutSec: 0.2 }).timeoutSec).toBe(1)
    expect(resolveCustomSearchConfig({ ...base, timeoutSec: 12 }).timeoutSec).toBe(12)
  })

  test('a missing URL is reported clearly', () => {
    const resolved = resolveCustomSearchConfig({
      allowHttp: false,
      allowPrivate: false,
      allowArbitraryHeaders: false,
    })
    expect(() => buildCustomSearchRequest(resolved, 'q')).toThrow(/has no URL/)
  })
})

describe('headers', () => {
  test('parses "Name: value; Name2: value2"', () => {
    expect(parseHeaderString('X-Api-Version: 2; Accept-Language: en-GB')).toEqual({
      'X-Api-Version': '2',
      'Accept-Language': 'en-GB',
    })
  })

  test('rejects header names outside the allowlist', () => {
    expect(() =>
      buildCustomSearchRequest(config({ headers: { 'X-Exfiltrate': '1' } }), 'q'),
    ).toThrow(/not in the safe allowlist/)
  })

  test('allows allowlisted headers and arbitrary ones when opted in', () => {
    const { init } = buildCustomSearchRequest(
      config({ headers: { 'x-api-key': 'k' } }),
      'q',
    )
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('k')

    const arbitrary = buildCustomSearchRequest(
      config({ headers: { 'X-Anything': 'v' }, allowArbitraryHeaders: true }),
      'q',
    )
    expect((arbitrary.init.headers as Record<string, string>)['X-Anything']).toBe('v')
  })

  test('rejects a header name that is not a valid token', () => {
    expect(() =>
      buildCustomSearchRequest(config({ headers: { 'X-Api Key': 'v' } }), 'q'),
    ).toThrow(/not a valid header name/)
  })

  test('rejects an auth header name that is not a valid token', () => {
    expect(() =>
      buildCustomSearchRequest(config({ apiKey: 'k', authHeader: 'X Api Key' }), 'q'),
    ).toThrow(/not a valid header name/)
  })

  test('rejects header values containing line breaks', () => {
    expect(() =>
      buildCustomSearchRequest(config({ headers: { 'X-Api-Key': 'a\r\nX-Evil: 1' } }), 'q'),
    ).toThrow(/contains a line break/)
  })
})

describe('buildAuthHeaders', () => {
  test('defaults to a Bearer token in Authorization', () => {
    expect(buildAuthHeaders(config({ apiKey: 'k' }))).toEqual({
      Authorization: 'Bearer k',
    })
  })

  test('honours an explicit header and scheme', () => {
    expect(
      buildAuthHeaders(config({ apiKey: 'k', authHeader: 'X-Api-Key', authScheme: 'Token' })),
    ).toEqual({ 'X-Api-Key': 'Token k' })
  })

  test('an empty scheme sends the bare token', () => {
    expect(buildAuthHeaders(config({ apiKey: 'k', authScheme: '' }))).toEqual({
      Authorization: 'k',
    })
  })

  test('an empty header name disables auth entirely', () => {
    expect(buildAuthHeaders(config({ apiKey: 'k', authHeader: '' }))).toEqual({})
  })

  test('no key means no auth header', () => {
    expect(buildAuthHeaders(config())).toEqual({})
  })

  test('preset query-param auth suppresses headers unless overridden', () => {
    const resolved = resolveCustomSearchConfig({
      preset: 'serpapi',
      apiKey: 'k',
      allowHttp: false,
      allowPrivate: false,
      allowArbitraryHeaders: false,
    })
    expect(buildAuthHeaders(resolved)).toEqual({})
    expect(buildAuthHeaders({ ...resolved, authHeader: 'X-Custom' })).toEqual({
      'X-Custom': 'Bearer k',
    })
  })
})

// ---------------------------------------------------------------------------
// Configuration: settings file, then env fallback
// ---------------------------------------------------------------------------

describe('configuration', () => {
  test('reads every field from /web-tools settings', () => {
    writeSettings({
      customSearchPreset: 'searxng',
      customSearchUrl: 'https://searx.example.com/search',
      customSearchMethod: 'post',
      customSearchQueryParam: 'query',
      customSearchJsonPath: 'payload.entries',
      customSearchParams: '{"language":"de"}',
      customSearchHeaders: 'X-Api-Key: abc',
      customSearchBodyTemplate: '{"q":"{query}"}',
      customSearchApiKey: 'sk-1',
      customSearchAuthHeader: 'X-Api-Key',
      customSearchAuthScheme: '',
      customSearchTimeoutSec: 12,
    })

    const settings = getCustomSearchSettings()
    expect(settings).toMatchObject({
      preset: 'searxng',
      url: 'https://searx.example.com/search',
      method: 'post',
      queryParam: 'query',
      jsonPath: 'payload.entries',
      params: '{"language":"de"}',
      headers: 'X-Api-Key: abc',
      bodyTemplate: '{"q":"{query}"}',
      apiKey: 'sk-1',
      authHeader: 'X-Api-Key',
      authScheme: '',
      timeoutSec: 12,
    })
  })

  test('settings win over environment variables', () => {
    process.env.WEB_SEARCH_API = 'https://env.example.com/search'
    process.env.WEB_KEY = 'env-key'
    writeSettings({ customSearchUrl: 'https://panel.example.com/search' })

    const settings = getCustomSearchSettings()
    expect(settings.url).toBe('https://panel.example.com/search')
    expect(settings.apiKey).toBe('env-key')
  })

  test('falls back to the WEB_* variables the adapter always read', () => {
    process.env.WEB_PROVIDER = 'searxng'
    process.env.WEB_SEARCH_API = 'https://searx.example.com/search'
    process.env.WEB_METHOD = 'POST'
    process.env.WEB_QUERY_PARAM = 'text'
    process.env.WEB_JSON_PATH = 'results'
    process.env.WEB_PARAMS = '{"safesearch":"1"}'
    process.env.WEB_HEADERS = 'Accept-Language: en'
    process.env.WEB_BODY_TEMPLATE = '{"q":"{query}"}'
    process.env.WEB_KEY = 'sk-env'
    process.env.WEB_AUTH_HEADER = 'X-Api-Key'
    process.env.WEB_AUTH_SCHEME = ''
    process.env.WEB_CUSTOM_TIMEOUT_SEC = '9'

    const settings = getCustomSearchSettings()
    expect(settings).toMatchObject({
      preset: 'searxng',
      url: 'https://searx.example.com/search',
      method: 'POST',
      queryParam: 'text',
      jsonPath: 'results',
      params: '{"safesearch":"1"}',
      headers: 'Accept-Language: en',
      bodyTemplate: '{"q":"{query}"}',
      apiKey: 'sk-env',
      authHeader: 'X-Api-Key',
      authScheme: '',
      timeoutSec: 9,
    })
  })

  test('WEB_AUTH_HEADER="" stays an explicit opt-out', () => {
    process.env.WEB_KEY = 'sk-env'
    process.env.WEB_AUTH_HEADER = ''
    expect(getCustomSearchSettings().authHeader).toBe('')
  })

  test('an empty auth field in the panel disables auth', () => {
    process.env.WEB_AUTH_HEADER = 'Authorization'
    writeSettings({ customSearchAuthHeader: '' })
    expect(getCustomSearchSettings().authHeader).toBe('')
  })

  test('isConfigured follows the presence of a preset or URL', () => {
    expect(customProvider.isConfigured()).toBe(false)
    writeSettings({ customSearchPreset: 'serpapi' })
    resetWebToolsSettingsCache()
    expect(customProvider.isConfigured()).toBe(true)
    writeSettings({ customSearchUrl: 'https://search.example.com/search' })
    resetWebToolsSettingsCache()
    expect(customProvider.isConfigured()).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// End-to-end over a real HTTP server
// ---------------------------------------------------------------------------

describe('customProvider.search', () => {
  beforeEach(() => {
    process.env.WEB_CUSTOM_ALLOW_HTTP = 'true'
    process.env.WEB_CUSTOM_ALLOW_PRIVATE = 'true'
  })

  test('GET: sends the query and maps the response', async () => {
    writeSettings({ customSearchUrl: `${baseUrl}/ok` })

    const output = await customProvider.search({ query: 'panda', num_results: 5 })

    expect(output.providerName).toBe('custom')
    expect(output.hits).toHaveLength(2)
    expect(output.hits[0]).toMatchObject({
      title: 'Custom hit',
      url: 'https://hit.example/a',
      description: 'first',
      source: 'hit.example',
    })
    expect(seen[0]).toMatchObject({ method: 'GET', path: '/ok' })
    expect(seen[0]!.search.q).toBe('panda')
    expect(seen[0]!.headers.accept).toBe('application/json')
  })

  test('POST: sends the body template and auth header', async () => {
    writeSettings({
      customSearchUrl: `${baseUrl}/ok`,
      customSearchMethod: 'POST',
      customSearchBodyTemplate: '{"text":"{query}"}',
      customSearchApiKey: 'sk-test',
      customSearchAuthHeader: 'X-Api-Key',
      customSearchAuthScheme: '',
    })

    await customProvider.search({ query: 'panda' })

    expect(seen[0]!.method).toBe('POST')
    expect(JSON.parse(seen[0]!.body!)).toEqual({ text: 'panda' })
    expect(seen[0]!.headers['x-api-key']).toBe('sk-test')
    expect(seen[0]!.headers.authorization).toBeUndefined()
  })

  test('uses the json path to find results in a nested payload', async () => {
    writeSettings({
      customSearchUrl: `${baseUrl}/nested`,
      customSearchJsonPath: 'payload.entries',
    })

    const output = await customProvider.search({ query: 'panda' })
    expect(output.hits).toHaveLength(1)
    expect(output.hits[0]).toMatchObject({ title: 'Nested', url: 'https://hit.example/n' })
  })

  test('retries once on a 5xx and succeeds', async () => {
    writeSettings({ customSearchUrl: `${baseUrl}/flaky` })

    const output = await customProvider.search({ query: 'panda' })

    expect(output.hits[0]?.title).toBe('Recovered')
    expect(seen).toHaveLength(2)
  })

  test('does not retry a 4xx', async () => {
    writeSettings({ customSearchUrl: `${baseUrl}/missing` })

    await expect(customProvider.search({ query: 'panda' })).rejects.toThrow(/error 404/)
    expect(seen).toHaveLength(1)
  })

  test('reports a non-JSON response instead of returning no results', async () => {
    writeSettings({ customSearchUrl: `${baseUrl}/html` })

    await expect(customProvider.search({ query: 'panda' })).rejects.toThrow(
      /non-JSON content \(content-type: text\/html\)/,
    )
    expect(seen).toHaveLength(1)
  })

  test('applies domain filters to the extracted hits', async () => {
    writeSettings({ customSearchUrl: `${baseUrl}/ok` })

    const output = await customProvider.search({
      query: 'panda',
      blocked_domains: ['blocked.example'],
    })
    expect(output.hits.map(hit => hit.url)).toEqual(['https://hit.example/a'])
  })

  test('warns once that outbound custom search is active', async () => {
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => {
      warnings.push(String(args[0]))
    }
    try {
      writeSettings({ customSearchUrl: `${baseUrl}/ok` })
      await customProvider.search({ query: 'one' })
      await customProvider.search({ query: 'two' })
    } finally {
      console.warn = originalWarn
    }
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('Custom search provider is active')
    expect(warnings[0]).toContain('127.0.0.1')
  })

  test('follows a same-origin redirect and keeps the auth header', async () => {
    writeSettings({
      customSearchUrl: `${baseUrl}/redir-same`,
      customSearchApiKey: 'sk-test',
      customSearchAuthHeader: 'X-Api-Key',
      customSearchAuthScheme: '',
    })

    const output = await customProvider.search({ query: 'panda' })

    expect(output.hits[0]?.title).toBe('Custom hit')
    expect(seen.map(entry => entry.path)).toEqual(['/redir-same', '/ok'])
    expect(seen[1]!.headers['x-api-key']).toBe('sk-test')
  })

  test('drops credential headers when a redirect changes origin', async () => {
    writeSettings({
      customSearchUrl: `${baseUrl}/redir-cross`,
      customSearchApiKey: 'sk-test',
      customSearchAuthHeader: 'X-Api-Key',
      customSearchAuthScheme: '',
    })

    const output = await customProvider.search({ query: 'panda' })

    expect(output.hits[0]?.title).toBe('Cross hit')
    expect(seenCross).toHaveLength(1)
    expect(seenCross[0]!.headers['x-api-key']).toBeUndefined()
    expect(seenCross[0]!.headers.authorization).toBeUndefined()
  })

  test('stops after too many redirects', async () => {
    writeSettings({ customSearchUrl: `${baseUrl}/redir-loop` })

    await expect(customProvider.search({ query: 'panda' })).rejects.toThrow(
      /redirected more than 5 times/,
    )
    expect(seen).toHaveLength(6)
  })

  test('rejects an oversized response', async () => {
    writeSettings({ customSearchUrl: `${baseUrl}/huge` })

    await expect(customProvider.search({ query: 'panda' })).rejects.toThrow(
      /over the 5242880-byte limit/,
    )
    expect(seen).toHaveLength(1)
  })

  test('redacts the API key from an upstream error body', async () => {
    writeSettings({
      customSearchUrl: `${baseUrl}/leak`,
      customSearchApiKey: 'sk-secret-123',
      customSearchAuthHeader: 'X-Api-Key',
      customSearchAuthScheme: '',
    })

    const error = await customProvider
      .search({ query: 'panda' })
      .then(() => null)
      .catch((err: Error) => err)

    expect(error).toBeInstanceOf(Error)
    expect(error!.message).toContain('***')
    expect(error!.message).not.toContain('sk-secret-123')
  })

  test('refuses a private endpoint without the opt-in', async () => {
    delete process.env.WEB_CUSTOM_ALLOW_PRIVATE
    writeSettings({ customSearchUrl: `${baseUrl}/ok` })

    await expect(customProvider.search({ query: 'panda' })).rejects.toThrow(
      /private or reserved address/,
    )
    expect(seen).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Pinned connections
// ---------------------------------------------------------------------------

describe('pinned connections', () => {
  const port = () => Number(new URL(baseUrl).port)

  test('the connection uses the validated address even if DNS changes', async () => {
    let calls = 0
    setCustomSearchTransportForTesting({
      resolve: async () => {
        calls += 1
        // The validated answer; a rebinding answer would be a private address
        // that this test can never reach.
        return calls === 1 ? ['127.0.0.1'] : ['10.255.255.1']
      },
    })
    process.env.WEB_CUSTOM_ALLOW_HTTP = 'true'
    process.env.WEB_CUSTOM_ALLOW_PRIVATE = 'true'
    writeSettings({ customSearchUrl: `http://rebind.test:${port()}/ok` })

    const output = await customProvider.search({ query: 'panda' })

    expect(output.hits.map(hit => hit.title)).toEqual(['Custom hit', 'Second hit'])
    // Resolved once, dialled the address that was validated, never re-resolved.
    expect(calls).toBe(1)
  })

  test('a private answer is refused before any socket is opened', async () => {
    let calls = 0
    setCustomSearchTransportForTesting({
      resolve: async () => {
        calls += 1
        return ['127.0.0.1']
      },
    })
    process.env.WEB_CUSTOM_ALLOW_HTTP = 'true'
    delete process.env.WEB_CUSTOM_ALLOW_PRIVATE
    writeSettings({ customSearchUrl: `http://rebind.test:${port()}/ok` })

    await expect(customProvider.search({ query: 'panda' })).rejects.toThrow(
      /resolves to a private or reserved address \(127\.0\.0\.1\)/,
    )
    expect(calls).toBe(1)
    expect(seen).toHaveLength(0)
  })

  test('every redirect hop is resolved and pinned again', async () => {
    const resolved: string[] = []
    setCustomSearchTransportForTesting({
      resolve: async hostname => {
        resolved.push(hostname)
        return ['127.0.0.1']
      },
    })
    process.env.WEB_CUSTOM_ALLOW_HTTP = 'true'
    process.env.WEB_CUSTOM_ALLOW_PRIVATE = 'true'
    writeSettings({ customSearchUrl: `http://first.test:${port()}/redir-host` })

    const output = await customProvider.search({ query: 'panda' })
    expect(output.hits).toHaveLength(2)
    expect(resolved).toEqual(['first.test', 'second.test'])
  })

  test('a caller abort destroys the in-flight request', async () => {
    process.env.WEB_CUSTOM_ALLOW_HTTP = 'true'
    process.env.WEB_CUSTOM_ALLOW_PRIVATE = 'true'
    writeSettings({ customSearchUrl: `${baseUrl}/hang` })

    const controller = new AbortController()
    const started = Date.now()
    const pending = customProvider.search({ query: 'panda' }, controller.signal)
    setTimeout(() => controller.abort(), 100)

    await expect(pending).rejects.toThrow()
    expect(Date.now() - started).toBeLessThan(2000)
    expect(seen).toHaveLength(1)
  })

  test('a stalled endpoint hits the configured timeout', async () => {
    process.env.WEB_CUSTOM_ALLOW_HTTP = 'true'
    process.env.WEB_CUSTOM_ALLOW_PRIVATE = 'true'
    process.env.WEB_CUSTOM_TIMEOUT_SEC = '1'
    writeSettings({ customSearchUrl: `${baseUrl}/hang` })

    const started = Date.now()
    await expect(customProvider.search({ query: 'panda' })).rejects.toThrow(
      /timed out after 1s/,
    )
    expect(Date.now() - started).toBeLessThan(4000)
  })

  test('does not reuse a pooled socket across hosts', async () => {
    setCustomSearchTransportForTesting({ resolve: async () => ['127.0.0.1'] })
    process.env.WEB_CUSTOM_ALLOW_HTTP = 'true'
    process.env.WEB_CUSTOM_ALLOW_PRIVATE = 'true'
    writeSettings({ customSearchUrl: `http://first.test:${port()}/ok` })
    await customProvider.search({ query: 'one' })
    await customProvider.search({ query: 'two' })
    expect(seen).toHaveLength(2)
    expect(seen.every(entry => entry.headers.host?.startsWith('first.test:'))).toBe(true)
  })
})

describe('buildPinnedLookup', () => {
  const capture = () => {
    let result: { address: string; family?: number } | Array<{ address: string; family: number }> | null = null
    const callback = (
      _err: Error | null,
      address: string | Array<{ address: string; family: number }>,
      family?: number,
    ) => {
      result = typeof address === 'string' ? { address, family } : address
    }
    return { callback, read: () => result }
  }

  test('answers the array form Bun uses', () => {
    const { callback, read } = capture()
    buildPinnedLookup({ address: '2606:4700:4700::1111', family: 6 })(
      'pinned.test',
      { all: true },
      callback,
    )
    expect(read()).toEqual([{ address: '2606:4700:4700::1111', family: 6 }])
  })

  test('answers the single-address form Node uses', () => {
    const { callback, read } = capture()
    buildPinnedLookup({ address: '93.184.216.34', family: 4 })('pinned.test', {}, callback)
    expect(read()).toEqual({ address: '93.184.216.34', family: 4 })
  })

  test('ignores the hostname it is asked about', () => {
    const { callback, read } = capture()
    const lookup = buildPinnedLookup({ address: '10.1.2.3', family: 4 })
    lookup('attacker.example', { all: true }, callback)
    expect(read()).toEqual([{ address: '10.1.2.3', family: 4 }])
  })
})

// ---------------------------------------------------------------------------
// TLS identity
// ---------------------------------------------------------------------------

describe('TLS identity', () => {
  // Self-signed, CN=pinned.test, valid for 100 years. Test-only material.
  const CERT = `-----BEGIN CERTIFICATE-----
MIIDJzCCAg+gAwIBAgIUbFiuTCZl9ywEKYTEtcJl5aBcplcwDQYJKoZIhvcNAQEL
BQAwFjEUMBIGA1UEAwwLcGlubmVkLnRlc3QwIBcNMjYxMjEzMDYxNTQ2WhgPMjEy
NjExMTkwNjE1NDZaMBYxFDASBgNVBAMMC3Bpbm5lZC50ZXN0MIIBIjANBgkqhkiG
9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnerSPT2gk3hXqrgozNVKvfbhI2TOslHPivUu
L7xdZK726jcdR6saS5t5Ct953ZafD8x3iLTc1sso/JUmVpamHoBJTLZFhol2Ohsd
jGL9LGR1+Zm+jYvqDMdwtE+O3dFGAyeAo29fX6Ap1e3MYVct576R9g6mvooia+ZP
GGFW3j5QytmENdRRn5ffpiP2Kfpw9PBns4oxA7F/NarBrtCQTVuFpv5yNVgoJAoa
UqRXFjX//LeSGgcl7aglKUdImvjyPujPWJPt+3MDQ0uTHZGDi9Lehqb0i52sdTeG
OM07WxIThFg7EZ5raYBIZSDNk5a+uvO3xI98rw/NNKlM7epKwwIDAQABo2swaTAd
BgNVHQ4EFgQUjev0ZZunx3Jj0SpveWPo8+7VoC8wHwYDVR0jBBgwFoAUjev0ZZun
x3Jj0SpveWPo8+7VoC8wDwYDVR0TAQH/BAUwAwEB/zAWBgNVHREEDzANggtwaW5u
ZWQudGVzdDANBgkqhkiG9w0BAQsFAAOCAQEAPTbvI8hLA4jYawq/xblqE5nRvZXF
XjKNxyLIYnG3ia3W6AkK9JOKFtoexk7lkkYrvRgJQoSbPFYCdBbYc7ztsUShqwgF
OPYCcNpiI+edl5U6Wj6NWJwxZv6kAHa/5EpoRIzUujpubxZWBykwPPnXDUi2Rt3u
5fXzK/Zzy7u2X+8AURBxu5/S31FcQdLJLPqCGDHz4Ag34zTrWORVYZjr9vxKpteF
mSiBy5e5qM7bXd5GcN0CBeNtKjfZTSroe6H5XzJBdGfMM7IX0/plWUybTfOd8Dnr
1JQn6v8Iawj9bCQwzK3nR3wM5LqpCG1AHdKlih1V+1BdLEGLBFZCM5Rtlw==
-----END CERTIFICATE-----`

  const KEY = `-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQCd6tI9PaCTeFeq
uCjM1Uq99uEjZM6yUc+K9S4vvF1krvbqNx1HqxpLm3kK33ndlp8PzHeItNzWyyj8
lSZWlqYegElMtkWGiXY6Gx2MYv0sZHX5mb6Ni+oMx3C0T47d0UYDJ4Cjb19foCnV
7cxhVy3nvpH2Dqa+iiJr5k8YYVbePlDK2YQ11FGfl9+mI/Yp+nD08GezijEDsX81
qsGu0JBNW4Wm/nI1WCgkChpSpFcWNf/8t5IaByXtqCUpR0ia+PI+6M9Yk+37cwND
S5MdkYOL0t6GpvSLnax1N4Y4zTtbEhOEWDsRnmtpgEhlIM2Tlr6687fEj3yvD800
qUzt6krDAgMBAAECggEAFePRjcynoBmL6W3Ktg4Q5ME+lxXnsv81KjlvVA2j0ouQ
TYojRGZ66CUeg7vTnDw/Q0TgAvKzNBEIVu7j2Bfc4hh9UKVpgMs4OLi+gVHNb2Rj
mBxQNjXBVVEmFdB7aNMUBebpZX5QNaSxd+aVMJ8RjXC0set5AKuMNvG/YA1KKdc4
pM77wrnkE8IU4Otf+KFBlPaPAa74wAi5y42QUsW6UP2qp4K9bMcR5MKEowL7DpAA
8yQhfOoyKxEpX5dkvQ1nuecmvrPPvpjc/UqGkCOCkFEkdVL5PpPDynsPusRLeacb
D6Sw96QBvEgtF5KzLeA9W9nERmQMFm5E8qNjuDIgmQKBgQDW+QnpjSKw1uGjm5Bg
nyuLyUQC8HLskwUOgdAMz6JoRfSOy0MAQSlP2HL031WLk9FdvlNp82XiGCUKOPVo
91z5q1+MKyc5jZDDD/F1SEkLbS5NAvc6fO3OgfumKb6iWlxYhm9phjMLBN6uTAkW
BlJN15lcaufyx5ESHF/PHIhvuQKBgQC8DjX+ZUwk0Qxyba2OEw0qrySC2fID80m3
hlkKVPTkcorjuB2nXkfD4j4SmOV8IB02J9+NhtSw3l2LC5OJl+kbBHwKuSOJisPe
1bW7v5xXRFBCtdk4PtFkAkk9m1JV0s13SF4dNlhbzkQXMg1BUjDHZdJ76/SKcLiP
MXhqOwE0WwKBgQCXG5k3HSkcav9SlMAI2vmuGbx/4Gq4FqQATYlj5/O+HiZI1WH0
ZNlYMcqki/RC15XcsjNKD3g3VEd9BwqiTPaC3U6dZZv93Z+7LZLJoRUPPiDEq2gD
KduzRDUS2NcSoje1VlIsN9PbVAH/PJ1KaQkjhIBdsRv30QYNV/qUx/azqQKBgQCa
XMPfTQECm4IvD25N17+QEPHUYtfwfCw/dAz0mSXnu0ncgE3/Czm3RaeUFmMQzz+L
K5GqF0nQ4MZCEz+IyuQyJC05lBziksAS0rN5KGBJla6YA7MJIy83e1TpN+yOvBmh
1wpBylEfEqH7tD8DJlcZ5a+vvtAdL0efaokgEcz8TwKBgDIykCaZxjCiZVgFyl8y
PlIjDt/HU10Ohp4TYBkWTgGEzW/VgGTKdHlXUsYzTSjMNIk6VAN0SbDPE2KM7L44
Fa/V/TmhoZzUZ+mRb8KKh9qzkDQwZxNG+gbWb8VYM8txdF/QeLym0uS45F14xYYi
vCvodq0D3VWZ9TEK39O0+UeK
-----END PRIVATE KEY-----`

  let tlsServer: ReturnType<typeof Bun.serve>
  let tlsPort = 0
  let tlsHosts: string[] = []

  beforeAll(() => {
    tlsServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      tls: { cert: CERT, key: KEY },
      fetch: request => {
        tlsHosts.push(request.headers.get('host') ?? '')
        return Response.json({
          results: [{ title: 'TLS hit', url: 'https://hit.example/tls' }],
        })
      },
    })
    tlsPort = tlsServer.port ?? 0
  })

  beforeEach(() => {
    tlsHosts = []
  })

  afterAll(() => tlsServer.stop(true))

  test('verifies the certificate against the hostname, not the pinned IP', async () => {
    setCustomSearchTransportForTesting({
      resolve: async () => ['127.0.0.1'],
      ca: CERT,
    })
    process.env.WEB_CUSTOM_ALLOW_PRIVATE = 'true'
    writeSettings({ customSearchUrl: `https://pinned.test:${tlsPort}/search` })

    const output = await customProvider.search({ query: 'panda' })
    expect(output.hits[0]?.title).toBe('TLS hit')
    // The Host header stayed the original name; the certificate was checked
    // against it, not against the pinned 127.0.0.1.
    expect(tlsHosts).toEqual([`pinned.test:${tlsPort}`])
  })

  test('rejects a certificate that does not match, with no bypass', async () => {
    setCustomSearchTransportForTesting({ resolve: async () => ['127.0.0.1'] })
    process.env.WEB_CUSTOM_ALLOW_PRIVATE = 'true'
    writeSettings({ customSearchUrl: `https://pinned.test:${tlsPort}/search` })

    await expect(customProvider.search({ query: 'panda' })).rejects.toThrow(
      /self[- ]signed|certificate|UNABLE_TO_VERIFY|DEPTH_ZERO/i,
    )
  })
})
