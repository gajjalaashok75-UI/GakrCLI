/**
 * Keyless provider registry and parallel runner.
 *
 * Every backend for a kind is queried at the same time and the results are
 * interleaved, so one blocked provider cannot empty the result set and the
 * first usable answer sets the pace instead of the slowest one.
 */

import { hostMatchesDomain, safeHostname } from '../providers/types.js'
import { durationSeconds } from './http.js'
import { bingFreeProvider } from './bing.js'
import { duckduckgoFreeProvider } from './duckduckgo.js'
import { openverseProvider } from './openverse.js'
import { youtubeProvider } from './youtube.js'
import type {
  FreeHit,
  FreeSearchKind,
  FreeSearchOptions,
  FreeSearchProvider,
} from './types.js'

export type { FreeHit, FreeSearchKind, FreeSearchOptions, FreeSearchProvider } from './types.js'

const PROVIDERS: FreeSearchProvider[] = [
  duckduckgoFreeProvider,
  bingFreeProvider,
  openverseProvider,
  youtubeProvider,
]

const METHOD_BY_KIND: Record<
  FreeSearchKind,
  'searchWeb' | 'searchImages' | 'searchVideos'
> = {
  web: 'searchWeb',
  image: 'searchImages',
  video: 'searchVideos',
}

export interface FreeSearchResult {
  hits: FreeHit[]
  providers: string[]
  errors: string[]
}

export function getFreeProviders(kind: FreeSearchKind): FreeSearchProvider[] {
  const method = METHOD_BY_KIND[kind]
  return PROVIDERS.filter(provider => typeof provider[method] === 'function')
}

interface DomainFilter {
  allowed_domains?: string[]
  blocked_domains?: string[]
}

export function filterByDomains(hits: FreeHit[], filter: DomainFilter): FreeHit[] {
  if (!filter.allowed_domains?.length && !filter.blocked_domains?.length) {
    return hits
  }
  return hits.filter(hit => {
    const host = safeHostname(hit.url)
    if (!host) return !filter.allowed_domains?.length
    if (filter.blocked_domains?.some(rule => hostMatchesDomain(host, rule))) {
      return false
    }
    if (filter.allowed_domains?.length) {
      return filter.allowed_domains.some(rule => hostMatchesDomain(host, rule))
    }
    return true
  })
}

function dedupeKeys(hit: FreeHit): string[] {
  return [hit.url, hit.image_url, hit.thumbnail_url, hit.embed_url].filter(
    (key): key is string => Boolean(key),
  )
}

/** Interleave providers so the top of the list is not all one source. */
export function mergeHits(groups: FreeHit[][], limit: number): FreeHit[] {
  const seen = new Set<string>()
  const merged: FreeHit[] = []
  const longest = Math.max(0, ...groups.map(group => group.length))

  for (let index = 0; index < longest; index++) {
    for (const group of groups) {
      const hit = group[index]
      if (!hit) continue

      const keys = dedupeKeys(hit)
      if (keys.some(key => seen.has(key))) continue
      for (const key of keys) seen.add(key)

      merged.push({ ...hit, position: merged.length + 1 })
      if (merged.length >= limit) return merged
    }
  }

  return merged
}

function withinDuration(
  hit: FreeHit,
  duration: FreeSearchOptions['duration'],
): boolean {
  if (!duration) return true
  const seconds = durationSeconds(hit.duration)
  if (seconds === undefined) return true
  if (duration === 'short') return seconds < 4 * 60
  if (duration === 'medium') return seconds >= 4 * 60 && seconds <= 20 * 60
  return seconds > 20 * 60
}

function errorMessage(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason)
  return message.replace(/\s+/g, ' ').trim().slice(0, 160)
}

export async function runFreeSearch(
  kind: FreeSearchKind,
  query: string,
  options: FreeSearchOptions & DomainFilter,
): Promise<FreeSearchResult> {
  const method = METHOD_BY_KIND[kind]
  const providers = getFreeProviders(kind)
  const errors: string[] = []

  const settled = await Promise.allSettled(
    providers.map(provider =>
      provider[method]!(query, {
        limit: options.limit,
        duration: options.duration,
        signal: options.signal,
      }),
    ),
  )

  if (options.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }

  const groups: FreeHit[][] = []
  settled.forEach((result, index) => {
    const name = providers[index]!.name
    if (result.status === 'fulfilled') {
      const usable =
        kind === 'video'
          ? result.value.filter(hit => withinDuration(hit, options.duration))
          : result.value
      if (usable.length > 0) {
        groups.push(filterByDomains(usable, options))
      }
    } else {
      errors.push(`${name}: ${errorMessage(result.reason)}`)
    }
  })

  return {
    hits: mergeHits(groups, options.limit),
    providers: providers.map(provider => provider.name),
    errors,
  }
}
