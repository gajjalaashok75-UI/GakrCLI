import { afterEach, describe, expect, mock, test } from 'bun:test'
import {
  runCommunityImageSearch,
  runCommunityTextSearch,
  runCommunityVideoSearch,
} from './communityPort.js'

const originalFetch = globalThis.fetch
type DuckCall = [
  string,
  Record<string, unknown> | undefined,
  Record<string, unknown> | undefined,
]

let searchImagesCalls: DuckCall[] = []
let searchVideosCalls: DuckCall[] = []
let searchImagesImpl: (...args: DuckCall) => Promise<unknown> = async () => ({
  results: [],
})
let searchVideosImpl: (...args: DuckCall) => Promise<unknown> = async () => ({
  results: [],
})

mock.module('duck-duck-scrape', () => ({
  SafeSearchType: {
    STRICT: 0,
    MODERATE: -1,
    OFF: -2,
  },
  searchImages: async (...args: DuckCall) => {
    searchImagesCalls.push(args)
    return searchImagesImpl(...args)
  },
  searchVideos: async (...args: DuckCall) => {
    searchVideosCalls.push(args)
    return searchVideosImpl(...args)
  },
}))

afterEach(() => {
  globalThis.fetch = originalFetch
  searchImagesCalls = []
  searchVideosCalls = []
  searchImagesImpl = async () => ({ results: [] })
  searchVideosImpl = async () => ({ results: [] })
})

describe('community DuckDuckGo search adapter', () => {
  test('parses DuckDuckGo HTML results regardless of anchor attribute order', async () => {
    const html = `
      <html>
        <body>
          <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fopenai.com%2F&amp;rut=abc">
            OpenAI | Research &amp; Deployment
          </a>
          <a class="result__snippet">Creating safe and beneficial AI systems.</a>
        </body>
      </html>
    `

    globalThis.fetch = (async () =>
      new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })) as unknown as typeof fetch

    const result = await runCommunityTextSearch({
      query: 'OpenAI official website',
      max_results: 2,
      retry_attempts: 0,
    })

    expect(result.error).toBeUndefined()
    expect(result.hits).toHaveLength(1)
    expect(result.hits[0].title).toBe('OpenAI | Research & Deployment')
    expect(result.hits[0].url).toBe('https://openai.com/')
    expect(result.hits[0].snippet).toBe(
      'Creating safe and beneficial AI systems.',
    )
  })

  test('uses structured DuckDuckGo image results before HTML fallback', async () => {
    searchImagesImpl = async () => ({
      results: [
        {
          title: 'OpenAI logo',
          url: 'https://openai.com/brand',
          image: 'https://images.example/openai.png',
          thumbnail: 'https://images.example/openai-thumb.png',
          source: 'OpenAI',
        },
      ],
    })
    globalThis.fetch = (async () =>
      new Response('', { status: 500 })) as unknown as typeof fetch

    const result = await runCommunityImageSearch({
      query: 'OpenAI logo',
      max_results: 1,
      retry_attempts: 0,
    })

    // Now with parallel retries, both safeSearch levels are attempted concurrently
    expect(searchImagesCalls.length).toBeGreaterThan(0)
    expect(searchImagesCalls[0][1]?.safeSearch).toBe(-2)
    expect(searchImagesCalls[0][2]?.headers).toBeTruthy()
    expect(result.hits).toEqual([
      {
        title: 'OpenAI logo',
        url: 'https://openai.com/brand',
        image_url: 'https://images.example/openai.png',
        thumbnail_url: 'https://images.example/openai-thumb.png',
        source: 'OpenAI',
        provider: 'duckduckgo',
        position: 1,
      },
    ])
  })

  test('keeps every image field DuckDuckGo returns', async () => {
    searchImagesImpl = async () => ({
      results: [
        {
          title: 'Red panda in a tree',
          url: 'https://example.com/red-panda',
          image: 'https://images.example/red-panda.jpg',
          thumbnail: 'https://images.example/red-panda-thumb.jpg',
          source: 'example.com',
          width: 1920,
          height: 1080,
          description: 'A red panda resting on a branch.',
        },
      ],
    })

    const result = await runCommunityImageSearch({
      query: 'red panda in a tree',
      max_results: 1,
      retry_attempts: 0,
    })

    expect(result.hits[0]).toMatchObject({
      title: 'Red panda in a tree',
      image_url: 'https://images.example/red-panda.jpg',
      thumbnail_url: 'https://images.example/red-panda-thumb.jpg',
      source: 'example.com',
      width: 1920,
      height: 1080,
      snippet: 'A red panda resting on a branch.',
      provider: 'duckduckgo',
    })
  })

  test('uses structured DuckDuckGo video results with duration filters', async () => {
    searchVideosImpl = async () => ({
      results: [
        {
          title: 'Node.js Tutorial',
          url: 'https://www.youtube.com/watch?v=abc',
          description: 'A practical Node.js tutorial.',
          image: 'https://img.youtube.com/vi/abc/hqdefault.jpg',
          duration: '4:20',
        },
      ],
    })
    globalThis.fetch = (async () =>
      new Response('', { status: 500 })) as unknown as typeof fetch

    const result = await runCommunityVideoSearch({
      query: 'node js tutorial',
      max_results: 1,
      retry_attempts: 0,
      duration: 'short',
    })

    // Now with parallel retries, both safeSearch levels are attempted concurrently
    expect(searchVideosCalls.length).toBeGreaterThan(0)
    expect(searchVideosCalls[0][1]).toMatchObject({
      safeSearch: -2,
      duration: 'short',
    })
    expect(searchVideosCalls[0][2]?.headers).toBeTruthy()
    expect(result.hits).toEqual([
      {
        title: 'Node.js Tutorial',
        url: 'https://www.youtube.com/watch?v=abc',
        snippet: 'A practical Node.js tutorial.',
        duration: '4:20',
        thumbnail_url: 'https://img.youtube.com/vi/abc/hqdefault.jpg',
        image_url: 'https://img.youtube.com/vi/abc/hqdefault.jpg',
        provider: 'duckduckgo',
        position: 1,
      },
    ])
  })

  test('keeps every video field DuckDuckGo returns', async () => {
    searchVideosImpl = async () => ({
      results: [
        {
          title: 'Red Panda Documentary',
          url: 'https://www.youtube.com/watch?v=xyz',
          description: 'A documentary about red pandas.',
          image: 'https://i.ytimg.com/vi/xyz/hqdefault.jpg',
          duration: '50:01',
          published: '2025-09-06T11:59:54.0000000',
          publishedOn: 'YouTube',
          publisher: 'Free Documentary - Nature',
          viewCount: 228061,
        },
      ],
    })

    const result = await runCommunityVideoSearch({
      query: 'red panda documentary',
      max_results: 1,
      retry_attempts: 0,
    })

    expect(result.hits[0]).toMatchObject({
      title: 'Red Panda Documentary',
      url: 'https://www.youtube.com/watch?v=xyz',
      snippet: 'A documentary about red pandas.',
      duration: '50:01',
      published_at: '2025-09-06T11:59:54.0000000',
      published_on: 'YouTube',
      publisher: 'Free Documentary - Nature',
      view_count: 228061,
      provider: 'duckduckgo',
    })
  })
})
