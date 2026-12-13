/**
 * Keyless image / video / web search adapter.
 *
 * ImageSearchTool and VideoSearchTool call into this module. All backends are
 * queried in parallel by `runFreeSearch` and the hits are merged, so a single
 * rate-limited provider (DuckDuckGo answers scraped traffic with a 202
 * "anomaly" page) no longer empties the result set.
 *
 * Results are cached briefly because agents tend to re-issue the same query
 * inside one turn.
 */

import { runFreeSearch, type FreeHit } from './freeProviders/index.js'

type DomainInput = {
  allowed_domains?: string[]
  blocked_domains?: string[]
}

type BaseSearchInput = DomainInput & {
  query: string
  max_results?: number
}

type VideoSearchInput = BaseSearchInput & {
  duration?: 'short' | 'medium' | 'long'
}

export type CommunityHit = {
  title: string
  url: string
  snippet?: string
  thumbnail_url?: string
  image_url?: string
  width?: number
  height?: number
  source?: string
  duration?: string
  published_at?: string
  publisher?: string
  published_on?: string
  view_count?: number
  embed_url?: string
  provider?: string
  position?: number
}

export type CommunitySearchResult = {
  hits: CommunityHit[]
  /** Backends that were queried for this result set. */
  providers?: string[]
  error?: string
}

const DEFAULT_MAX_RESULTS = 8
const CACHE_TTL_MS = 300000 // 5 minutes
const MAX_CACHE_ENTRIES = 100

const searchCache = new Map<
  string,
  { result: CommunitySearchResult; timestamp: number }
>()

function getCacheKey(
  query: string,
  type: 'text' | 'image' | 'video',
  duration?: string,
): string {
  const key = `${type}:${query}`
  return duration ? `${key}:${duration}` : key
}

function getFromCache(cacheKey: string): CommunitySearchResult | null {
  const cached = searchCache.get(cacheKey)
  if (!cached) return null

  if (Date.now() - cached.timestamp > CACHE_TTL_MS) {
    searchCache.delete(cacheKey)
    return null
  }

  return cached.result
}

function setInCache(cacheKey: string, result: CommunitySearchResult): void {
  searchCache.set(cacheKey, { result, timestamp: Date.now() })

  if (searchCache.size > MAX_CACHE_ENTRIES) {
    const firstKey = searchCache.keys().next().value
    if (firstKey) searchCache.delete(firstKey)
  }
}

function toCommunityHits(hits: FreeHit[]): CommunityHit[] {
  return hits.map(hit => ({
    title: hit.title,
    url: hit.url,
    snippet: hit.snippet,
    thumbnail_url: hit.thumbnail_url,
    image_url: hit.image_url,
    width: hit.width,
    height: hit.height,
    source: hit.source,
    duration: hit.duration,
    published_at: hit.published_at,
    publisher: hit.publisher,
    published_on: hit.published_on,
    view_count: hit.view_count,
    embed_url: hit.embed_url,
    provider: hit.provider,
    position: hit.position,
  }))
}

function rankTextHits(hits: CommunityHit[]): CommunityHit[] {
  // Deduplicate by URL first
  const seen = new Set<string>()
  const unique = hits.filter(hit => {
    if (seen.has(hit.url)) return false
    seen.add(hit.url)
    return true
  })

  const scored = unique.map((hit, index) => {
    let score = 0

    // Title quality: prefer titles with 5-15 words (neither too short nor too long)
    const titleWords = hit.title.split(/\s+/).filter(Boolean).length
    if (titleWords >= 8 && titleWords <= 12) {
      score += 0.35
    } else if (titleWords >= 5 && titleWords <= 15) {
      score += 0.25
    } else if (titleWords >= 2) {
      score += 0.1
    }

    // Snippet quality: longer, more informative snippets score higher
    const snippetWords = (hit.snippet ?? '').split(/\s+/).filter(Boolean).length
    if (snippetWords > 40) {
      score += 0.35
    } else if (snippetWords > 20) {
      score += 0.25
    } else if (snippetWords > 10) {
      score += 0.15
    }

    // Position score: earlier results get higher scores
    const positionScore = (1 - index / Math.max(unique.length, 1)) * 0.2
    score += positionScore

    // Domain authority: educational/government/non-profit domains score higher
    if (/[.]edu|[.]gov|[.]org/i.test(hit.url)) {
      score += 0.2
    }

    // Penalize commercial domains slightly
    if (/[.]com|[.]co/i.test(hit.url)) {
      score += 0.05
    }

    // Penalize extremely long URLs (likely tracking/complex URLs)
    if (hit.url.length > 150) {
      score -= 0.1
    }

    // Penalize short URLs (often low-quality or redirects)
    if (hit.url.length < 20) {
      score -= 0.05
    }

    return { hit, score }
  })

  return scored
    .sort((a, b) => b.score - a.score)
    .map(entry => entry.hit)
}

function rankImageHits(hits: CommunityHit[]): CommunityHit[] {
  // Deduplicate by thumbnail_url or URL
  const seen = new Set<string>()
  const unique = hits.filter(hit => {
    const key = hit.thumbnail_url || hit.url
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })

  const scored = unique.map((hit, index) => {
    let score = 0

    // Title quality
    const titleWords = hit.title.split(/\s+/).filter(Boolean).length
    if (titleWords >= 2 && titleWords <= 10) {
      score += 0.3
    } else if (titleWords >= 2) {
      score += 0.2
    }

    // Thumbnail availability (very important for images)
    if (hit.thumbnail_url) {
      score += 0.35
    }

    // No per-source boost here: hits are merged round-robin across backends, so
    // rewarding one image host would push that backend's whole page to the top.

    // Position score
    const positionScore = (1 - index / Math.max(unique.length, 1)) * 0.15
    score += positionScore

    return { hit, score }
  })

  return scored
    .sort((a, b) => b.score - a.score)
    .map(entry => entry.hit)
}

function rankVideoHits(hits: CommunityHit[]): CommunityHit[] {
  // Deduplicate by URL
  const seen = new Set<string>()
  const unique = hits.filter(hit => {
    if (seen.has(hit.url)) return false
    seen.add(hit.url)
    return true
  })

  const scored = unique.map((hit, index) => {
    let score = 0

    // Title quality: video titles typically 3-20 words
    const titleWords = hit.title.split(/\s+/).filter(Boolean).length
    if (titleWords >= 5 && titleWords <= 15) {
      score += 0.3
    } else if (titleWords >= 3 && titleWords <= 20) {
      score += 0.2
    } else if (titleWords >= 2) {
      score += 0.1
    }

    // Snippet quality (video description)
    const snippetWords = (hit.snippet ?? '').split(/\s+/).filter(Boolean).length
    if (snippetWords > 50) {
      score += 0.25
    } else if (snippetWords > 20) {
      score += 0.2
    } else if (snippetWords > 10) {
      score += 0.1
    }

    // Duration availability (useful metadata)
    if (hit.duration) {
      score += 0.1
    }

    // Thumbnail availability
    if (hit.thumbnail_url) {
      score += 0.1
    }

    // Position score
    const positionScore = (1 - index / Math.max(unique.length, 1)) * 0.15
    score += positionScore

    // Reputable video sources
    if (/(youtube|vimeo|ted|bbc|pbs|netflix|twitch|dailymotion)/i.test(hit.url)) {
      score += 0.2
    }

    return { hit, score }
  })

  return scored
    .sort((a, b) => b.score - a.score)
    .map(entry => entry.hit)
}

function withPositions(hits: CommunityHit[]): CommunityHit[] {
  return hits.map((hit, index) => ({ ...hit, position: index + 1 }))
}

function summarizeErrors(errors: string[]): string | undefined {
  if (errors.length === 0) return undefined
  return Array.from(new Set(errors)).join('; ')
}

export async function runCommunityTextSearch(
  input: BaseSearchInput,
): Promise<CommunitySearchResult> {
  const outcome = await runKeylessWebSearch(input)
  const error = summarizeErrors(outcome.errors)
  return {
    hits: outcome.hits,
    providers: outcome.queried,
    ...(error ? { error } : {}),
  }
}

export type KeylessWebOutcome = {
  hits: CommunityHit[]
  /** Backends that were queried, whether or not they answered. */
  queried: string[]
  /** `backend: message` entries for the backends that threw. */
  errors: string[]
}

/**
 * Parallel keyless web search with the raw per-backend failures kept separate.
 * `runSearch` needs them to tell "one backend was blocked, the other simply had
 * nothing" apart from "every backend failed", which a joined string cannot.
 */
export async function runKeylessWebSearch(
  input: BaseSearchInput & { signal?: AbortSignal },
): Promise<KeylessWebOutcome> {
  const maxResults = input.max_results ?? DEFAULT_MAX_RESULTS
  const cacheKey = getCacheKey(input.query, 'text')
  const cached = getFromCache(cacheKey)
  if (cached) {
    return { hits: cached.hits, queried: cached.providers ?? [], errors: [] }
  }

  try {
    const { hits, providers, errors } = await runFreeSearch('web', input.query, {
      limit: maxResults,
      allowed_domains: input.allowed_domains,
      blocked_domains: input.blocked_domains,
      signal: input.signal,
    })

    const ranked = withPositions(
      rankTextHits(toCommunityHits(hits)).slice(0, maxResults),
    )
    if (ranked.length > 0) {
      setInCache(cacheKey, { hits: ranked, providers })
    }
    return { hits: ranked, queried: providers, errors }
  } catch (error) {
    return {
      hits: [],
      queried: [],
      errors: [error instanceof Error ? error.message : String(error)],
    }
  }
}

export async function runCommunityImageSearch(
  input: BaseSearchInput,
): Promise<CommunitySearchResult> {
  const maxResults = input.max_results ?? DEFAULT_MAX_RESULTS
  const cacheKey = getCacheKey(input.query, 'image')
  const cached = getFromCache(cacheKey)
  if (cached) return cached

  try {
    const { hits, providers, errors } = await runFreeSearch(
      'image',
      input.query,
      {
        limit: maxResults,
        allowed_domains: input.allowed_domains,
        blocked_domains: input.blocked_domains,
      },
    )

    const ranked = rankImageHits(toCommunityHits(hits)).slice(0, maxResults)
    const error = summarizeErrors(errors)
    const result: CommunitySearchResult = {
      hits: withPositions(ranked),
      providers,
      ...(error ? { error } : {}),
    }

    if (result.hits.length > 0) setInCache(cacheKey, result)
    return result
  } catch (error) {
    return {
      hits: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export async function runCommunityVideoSearch(
  input: VideoSearchInput,
): Promise<CommunitySearchResult> {
  const maxResults = input.max_results ?? DEFAULT_MAX_RESULTS
  const cacheKey = getCacheKey(input.query, 'video', input.duration)
  const cached = getFromCache(cacheKey)
  if (cached) return cached

  try {
    const { hits, providers, errors } = await runFreeSearch(
      'video',
      input.query,
      {
        limit: maxResults,
        duration: input.duration,
        allowed_domains: input.allowed_domains,
        blocked_domains: input.blocked_domains,
      },
    )

    const ranked = rankVideoHits(toCommunityHits(hits)).slice(0, maxResults)
    const error = summarizeErrors(errors)
    const result: CommunitySearchResult = {
      hits: withPositions(ranked),
      providers,
      ...(error ? { error } : {}),
    }

    if (result.hits.length > 0) setInCache(cacheKey, result)
    return result
  } catch (error) {
    return {
      hits: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
