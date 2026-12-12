import { describe, expect, test } from 'bun:test'
import { filterByDomains, getFreeProviders, mergeHits, runFreeSearch } from './index.js'
import type { FreeHit } from './types.js'

function hit(provider: string, index: number, extra: Partial<FreeHit> = {}): FreeHit {
  return {
    title: `${provider} ${index}`,
    url: `https://${provider}.example/${index}`,
    provider,
    ...extra,
  }
}

describe('getFreeProviders', () => {
  test('image and video kinds use different backends', () => {
    expect(getFreeProviders('image').map(provider => provider.name)).toEqual([
      'duckduckgo',
      'bing-html',
      'openverse',
    ])
    expect(getFreeProviders('video').map(provider => provider.name)).toEqual([
      'duckduckgo',
      'bing-html',
      'youtube',
    ])
    expect(getFreeProviders('web').map(provider => provider.name)).toEqual([
      'duckduckgo',
      'bing-html',
    ])
  })
})

describe('mergeHits', () => {
  test('interleaves providers so one source does not dominate', () => {
    const merged = mergeHits(
      [
        [hit('a', 1), hit('a', 2)],
        [hit('b', 1), hit('b', 2)],
      ],
      4,
    )
    expect(merged.map(entry => entry.url)).toEqual([
      'https://a.example/1',
      'https://b.example/1',
      'https://a.example/2',
      'https://b.example/2',
    ])
    expect(merged.map(entry => entry.position)).toEqual([1, 2, 3, 4])
  })

  test('drops duplicates by url, image or thumbnail', () => {
    const merged = mergeHits(
      [
        [hit('a', 1, { image_url: 'https://img.example/same.jpg' })],
        [hit('b', 1, { image_url: 'https://img.example/same.jpg' })],
      ],
      5,
    )
    expect(merged).toHaveLength(1)
  })

  test('honours the limit', () => {
    expect(mergeHits([[hit('a', 1), hit('a', 2), hit('a', 3)]], 2)).toHaveLength(2)
  })
})

describe('filterByDomains', () => {
  const hits = [hit('a', 1), hit('b', 1)]

  test('keeps everything without filters', () => {
    expect(filterByDomains(hits, {})).toHaveLength(2)
  })

  test('applies allowed and blocked domains with subdomain matching', () => {
    const mixed = [
      { title: 'x', url: 'https://www.example.com/page', provider: 'a' },
      { title: 'y', url: 'https://other.test/page', provider: 'a' },
    ]
    expect(filterByDomains(mixed, { allowed_domains: ['example.com'] })).toHaveLength(1)
    expect(filterByDomains(mixed, { blocked_domains: ['example.com'] })).toHaveLength(1)
  })
})

describe('runFreeSearch', () => {
  test('reports a failure for every backend instead of throwing', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response('blocked', { status: 429 })) as unknown as typeof fetch

    try {
      const result = await runFreeSearch('image', 'blocked query', { limit: 3 })
      expect(result.hits).toEqual([])
      expect(result.providers).toEqual(['duckduckgo', 'bing-html', 'openverse'])
      expect(result.errors.length).toBeGreaterThan(0)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('stops immediately when the caller aborts', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(
      runFreeSearch('web', 'aborted query', { limit: 3, signal: controller.signal }),
    ).rejects.toThrow()
  })
})
