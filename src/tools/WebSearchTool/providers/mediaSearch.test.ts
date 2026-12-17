/**
 * Keyed-provider integration tests.
 *
 * A real HTTP server stands in for the vendor APIs, so these tests exercise the
 * actual request building, auth headers and response parsing rather than a
 * stubbed fetch. Base URLs are pointed at the server through the same settings
 * and env knobs a proxy/gateway deployment would use.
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
import {
  getKeyedMediaProviders,
  runKeyedMediaSearch,
  runSearch,
} from './index.js'
import { isoDurationToClock } from './bing.js'

const ENV_KEYS = [
  'BRAVE_API_KEY',
  'BRAVE_API_BASE_URL',
  'BING_API_KEY',
  'BING_API_BASE_URL',
  'FIRECRAWL_API_KEY',
  'FIRECRAWL_API_URL',
  'TAVILY_API_KEY',
  'EXA_API_KEY',
  'WEB_SEARCH_PROVIDER',
] as const

type SeenRequest = { path: string; headers: Record<string, string>; body?: any }

let server: ReturnType<typeof Bun.serve>
let baseUrl: string
let seen: SeenRequest[] = []
let overrides: Record<string, number> = {}
let tempDir: string
let previousOverride: string | undefined
const originalEnv = new Map<string, string | undefined>()

const braveWeb = {
  web: {
    results: [
      {
        title: 'Brave web hit',
        url: 'https://brave.example/web',
        description: 'web description',
      },
    ],
  },
}

const braveImages = {
  results: [
    {
      title: 'Brave image',
      url: 'https://page.example/brave',
      source: 'page.example',
      thumbnail: { src: 'https://thumb.example/brave.jpg' },
      properties: { url: 'https://img.example/brave.jpg', width: 800, height: 600 },
    },
  ],
}

const braveVideos = {
  results: [
    {
      title: 'Brave video',
      url: 'https://video.example/brave',
      description: 'video description',
      thumbnail: { src: 'https://thumb.example/brave-video.jpg' },
      video: { duration: '04:13', views: '1.2K', publisher: 'Brave Channel' },
      page_age: '2025-01-02T03:04:05',
    },
  ],
}

const bingWeb = {
  webPages: {
    value: [
      { name: 'Bing web hit', url: 'https://bing.example/web', snippet: 'bing snippet' },
    ],
  },
}

const bingImages = {
  value: [
    {
      name: 'Bing image',
      contentUrl: 'https://img.example/bing.png',
      hostPageUrl: 'https://page.example/bing',
      thumbnailUrl: 'https://thumb.example/bing.png',
      width: 1024,
      height: 768,
    },
  ],
}

const bingVideos = {
  value: [
    {
      name: 'Bing video',
      hostPageUrl: 'https://video.example/bing',
      contentUrl: 'https://video.example/bing.mp4',
      thumbnailUrl: 'https://thumb.example/bing.jpg',
      duration: 'PT4M13S',
      publisher: [{ name: 'Bing Channel' }],
      viewCount: 42,
      datePublished: '2025-03-04T05:06:07Z',
    },
  ],
}

const firecrawlWeb = {
  success: true,
  data: {
    web: [
      {
        title: 'Firecrawl web hit',
        url: 'https://firecrawl.example/web',
        description: 'firecrawl description',
      },
    ],
  },
}

const firecrawlImages = {
  success: true,
  data: {
    images: [
      {
        title: 'Firecrawl image',
        imageUrl: 'https://img.example/firecrawl.jpg',
        imageWidth: 640,
        imageHeight: 480,
        url: 'https://page.example/firecrawl',
      },
    ],
  },
}

const tavilyImages = {
  results: [
    { title: 'Tavily web hit', url: 'https://tavily.example/web', content: 'tavily content' },
  ],
  images: [{ url: 'https://img.example/tavily.jpg', description: 'Tavily image' }],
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

  const forced = overrides[path]
  if (forced) {
    seen.push({ path, headers })
    return json({ error: 'forced failure' }, forced)
  }

  if (path === '/res/v1/web/search') {
    seen.push({ path, headers })
    return json(braveWeb)
  }
  if (path === '/res/v1/images/search') {
    seen.push({ path, headers })
    return json(braveImages)
  }
  if (path === '/res/v1/videos/search') {
    seen.push({ path, headers })
    return json(braveVideos)
  }
  if (path === '/v7.0/search') {
    seen.push({ path, headers })
    return json(bingWeb)
  }
  if (path === '/v7.0/images/search') {
    seen.push({ path, headers })
    return json(bingImages)
  }
  if (path === '/v7.0/videos/search') {
    seen.push({ path, headers })
    return json(bingVideos)
  }
  if (path === '/v2/search') {
    const body = await req.json()
    seen.push({ path, headers, body })
    const wantsImages = Array.isArray(body?.sources) && body.sources.includes('images')
    return json(wantsImages ? firecrawlImages : firecrawlWeb)
  }
  if (path === '/search' && req.method === 'POST') {
    seen.push({ path, headers, body: await req.json() })
    return json(tavilyImages)
  }

  return json({ error: 'not found' }, 404)
}

function setEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

function configureKeys(keys: { brave?: boolean; bing?: boolean; firecrawl?: boolean; tavily?: boolean }): void {
  setEnv('BRAVE_API_KEY', keys.brave ? 'brave-key' : undefined)
  setEnv('BING_API_KEY', keys.bing ? 'bing-key' : undefined)
  writeSettings({
    ...(keys.firecrawl ? { firecrawlApiKey: 'fc-key', firecrawlApiUrl: baseUrl } : {}),
    ...(keys.tavily ? { tavilyApiKey: 'tvly-key', tavilyEndpointUrl: baseUrl } : {}),
  })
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
  tempDir = mkdtempSync(join(tmpdir(), 'gakrcli-media-test-'))
  setGakrCLIConfigHomeDirForTesting(tempDir)
  for (const key of ENV_KEYS) {
    originalEnv.set(key, process.env[key])
    delete process.env[key]
  }
  setEnv('BRAVE_API_BASE_URL', baseUrl)
  setEnv('BING_API_BASE_URL', baseUrl)
  writeSettings({})
  seen = []
  overrides = {}
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = originalEnv.get(key)
    setEnv(key, value)
  }
  originalEnv.clear()
  setGakrCLIConfigHomeDirForTesting(previousOverride)
  resetWebToolsSettingsCache()
  rmSync(tempDir, { recursive: true, force: true })
})

describe('keyed web search', () => {
  test('Brave web search sends its subscription token and maps hits', async () => {
    configureKeys({ brave: true })
    setEnv('WEB_SEARCH_PROVIDER', 'brave')

    const output = await runSearch({ query: 'panda' })

    expect(output.providerName).toBe('brave')
    expect(output.hits[0]).toMatchObject({
      title: 'Brave web hit',
      url: 'https://brave.example/web',
      description: 'web description',
    })
    const request = seen.find(r => r.path === '/res/v1/web/search')
    expect(request?.headers['x-subscription-token']).toBe('brave-key')
  })

  test('Bing web search sends its API key and maps hits', async () => {
    configureKeys({ bing: true })
    setEnv('WEB_SEARCH_PROVIDER', 'bing')

    const output = await runSearch({ query: 'panda' })

    expect(output.providerName).toBe('bing')
    expect(output.hits[0]).toMatchObject({
      title: 'Bing web hit',
      url: 'https://bing.example/web',
      description: 'bing snippet',
    })
    const request = seen.find(r => r.path === '/v7.0/search')
    expect(request?.headers['ocp-apim-subscription-key']).toBe('bing-key')
  })

  test('auto mode picks one of the configured keyed providers', async () => {
    configureKeys({ firecrawl: true, brave: true })
    const output = await runSearch({ query: 'panda' })
    expect(['firecrawl', 'brave']).toContain(output.providerName)
    expect(output.hits).toHaveLength(1)
  })
})

describe('keyed image search', () => {
  test('queries one randomly chosen configured provider', async () => {
    configureKeys({ brave: true, bing: true, firecrawl: true, tavily: true })

    const first = await runKeyedMediaSearch(
      'image',
      { query: 'panda', num_results: 5 },
      undefined,
      () => 0.999,
    )
    expect(first.errors).toEqual([])
    expect(first.providers).toEqual(['firecrawl'])
    expect(first.hits).toHaveLength(1)
    expect(first.hits[0]).toMatchObject({
      title: 'Firecrawl image',
      image_url: 'https://img.example/firecrawl.jpg',
      width: 640,
      height: 480,
    })

    seen = []
    const second = await runKeyedMediaSearch(
      'image',
      { query: 'panda', num_results: 5 },
      undefined,
      () => 0,
    )
    expect(second.providers).toEqual(['tavily'])
    expect(second.hits[0]).toMatchObject({
      title: 'Tavily image',
      image_url: 'https://img.example/tavily.jpg',
    })
  })

  test('sends the images source to Firecrawl and include_images to Tavily', async () => {
    configureKeys({ firecrawl: true, tavily: true })

    await runKeyedMediaSearch(
      'image',
      { query: 'panda', num_results: 3 },
      undefined,
      () => 0.999,
    )

    const firecrawl = seen.find(r => r.path === '/v2/search')
    expect(firecrawl?.body?.sources).toEqual(['images'])
    expect(firecrawl?.body?.limit).toBe(3)
    expect(firecrawl?.headers.authorization).toBe('Bearer fc-key')

    seen = []
    await runKeyedMediaSearch(
      'image',
      { query: 'panda', num_results: 3 },
      undefined,
      () => 0,
    )

    const tavily = seen.find(r => r.path === '/search')
    expect(tavily?.body).toMatchObject({
      include_images: true,
      include_image_descriptions: true,
    })
    expect(tavily?.headers.authorization).toBe('Bearer tvly-key')
  })

  test('a failing provider falls back to the next configured provider', async () => {
    configureKeys({ brave: true, bing: true })
    overrides['/res/v1/images/search'] = 429

    const output = await runKeyedMediaSearch(
      'image',
      { query: 'panda' },
      undefined,
      () => 0.999,
    )

    expect(output.providers).toEqual(['bing'])
    expect(output.hits).toHaveLength(1)
    expect(output.errors).toHaveLength(1)
    expect(output.errors[0]).toContain('brave')
    expect(output.errors[0]).toContain('429')
  })

  test('applies blocked domains to keyed hits', async () => {
    configureKeys({ brave: true, bing: true })

    const output = await runKeyedMediaSearch(
      'image',
      { query: 'panda', blocked_domains: ['page.example'] },
      undefined,
      () => 0.999,
    )

    expect(output.hits).toEqual([])
    expect(output.providers).toEqual(['brave'])
  })

  test('skips providers whose key is not configured', async () => {
    configureKeys({ brave: true })
    expect(getKeyedMediaProviders('image').map(p => p.name)).toEqual(['brave'])

    const output = await runKeyedMediaSearch('image', { query: 'panda' })
    expect(output.providers).toEqual(['brave'])
    expect(seen.map(r => r.path)).toEqual(['/res/v1/images/search'])
  })
})

describe('keyed video search', () => {
  test('Brave and Bing are the video-capable providers', () => {
    configureKeys({ brave: true, bing: true, firecrawl: true, tavily: true })
    expect(getKeyedMediaProviders('video').map(p => p.name)).toEqual(['brave', 'bing'])
  })

  test('maps duration, publisher, views and publish date', async () => {
    configureKeys({ brave: true, bing: true })

    const braveOutput = await runKeyedMediaSearch(
      'video',
      { query: 'panda' },
      undefined,
      () => 0.999,
    )
    expect(braveOutput.errors).toEqual([])
    expect(braveOutput.hits[0]).toMatchObject({
      title: 'Brave video',
      description: 'video description',
      duration: '04:13',
      publisher: 'Brave Channel',
      view_count: 1200,
      published_at: '2025-01-02T03:04:05',
      thumbnail_url: 'https://thumb.example/brave-video.jpg',
    })

    seen = []
    const bingOutput = await runKeyedMediaSearch(
      'video',
      { query: 'panda' },
      undefined,
      () => 0,
    )
    expect(bingOutput.errors).toEqual([])
    expect(bingOutput.hits[0]).toMatchObject({
      title: 'Bing video',
      duration: '4:13',
      publisher: 'Bing Channel',
      view_count: 42,
      published_at: '2025-03-04T05:06:07Z',
      thumbnail_url: 'https://thumb.example/bing.jpg',
    })
  })

  test('never calls the image endpoints for a video search', async () => {
    configureKeys({ brave: true, bing: true })
    await runKeyedMediaSearch(
      'video',
      { query: 'panda' },
      undefined,
      () => 0.999,
    )
    await runKeyedMediaSearch('video', { query: 'panda' }, undefined, () => 0)
    expect(seen.map(r => r.path).sort()).toEqual([
      '/res/v1/videos/search',
      '/v7.0/videos/search',
    ])
  })
})

describe('isoDurationToClock', () => {
  test('converts Bing durations to m:ss / h:mm:ss', () => {
    expect(isoDurationToClock('PT4M13S')).toBe('4:13')
    expect(isoDurationToClock('PT1H2M3S')).toBe('1:02:03')
    expect(isoDurationToClock('PT45S')).toBe('0:45')
    expect(isoDurationToClock('P1DT1H')).toBe('25:00:00')
    expect(isoDurationToClock('nonsense')).toBeUndefined()
    expect(isoDurationToClock(undefined)).toBeUndefined()
  })
})
