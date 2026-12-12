/**
 * Brave Search API provider.
 *   web     GET {base}/res/v1/web/search?q=...
 *   images  GET {base}/res/v1/images/search?q=...
 *   videos  GET {base}/res/v1/videos/search?q=...
 * Auth: X-Subscription-Token: <key>   (bare token — no "Bearer" prefix)
 *
 * Brave runs an independent web index (~30B pages) — useful as a non-Google,
 * non-Bing fallback in the auto chain. Image and video search share the same
 * subscription, so ImageSearchTool/VideoSearchTool use them whenever a Brave
 * key is configured.
 */

import { getBraveApiKey, getBraveBaseUrl } from '../../webToolsConfig.js'
import type { SearchHit, SearchInput, SearchProvider } from './types.js'
import {
  applyDomainFilters,
  getMaxResults,
  safeHostname,
  type ProviderOutput,
} from './types.js'

type BraveEndpoint = 'web' | 'images' | 'videos'

const ENDPOINT_PATH: Record<BraveEndpoint, string> = {
  web: '/res/v1/web/search',
  images: '/res/v1/images/search',
  videos: '/res/v1/videos/search',
}

async function braveRequest(
  endpoint: BraveEndpoint,
  input: SearchInput,
  signal?: AbortSignal,
): Promise<any> {
  const apiKey = getBraveApiKey()
  if (!apiKey) {
    throw new Error('Brave is not configured. Set an API key in /web-tools or BRAVE_API_KEY.')
  }

  const url = new URL(`${getBraveBaseUrl()}${ENDPOINT_PATH[endpoint]}`)
  url.searchParams.set('q', input.query)
  url.searchParams.set('count', String(getMaxResults(input)))

  const res = await fetch(url.toString(), {
    headers: {
      'X-Subscription-Token': apiKey,
      Accept: 'application/json',
    },
    signal,
  })

  if (!res.ok) {
    throw new Error(
      `Brave ${endpoint} search error ${res.status}: ${await res.text().catch(() => '')}`,
    )
  }

  return res.json()
}

function mapWebHit(r: any): SearchHit {
  return {
    title: r.title ?? '',
    url: r.url ?? '',
    description: r.description,
    source: r.url ? safeHostname(r.url) : undefined,
  }
}

function mapImageHit(r: any): SearchHit {
  const pageUrl: string | undefined = r.url
  const imageUrl: string | undefined = r.properties?.url
  return {
    title: r.title ?? pageUrl ?? imageUrl ?? '',
    url: pageUrl ?? imageUrl ?? '',
    image_url: imageUrl,
    thumbnail_url: r.thumbnail?.src,
    width: r.properties?.width,
    height: r.properties?.height,
    source: r.source ?? (pageUrl ? safeHostname(pageUrl) : undefined),
  }
}

const VIEW_MULTIPLIER: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9 }

/** Brave reports views as "1234" or "1.2K"; both mean the same thing. */
function parseViews(raw: unknown): number | undefined {
  if (typeof raw === 'number') return raw
  if (typeof raw !== 'string') return undefined
  const match = /^([\d.]+)\s*([kmb])?$/i.exec(raw.trim().replace(/,/g, ''))
  if (!match) return undefined
  const value = Number(match[1])
  if (!Number.isFinite(value)) return undefined
  const multiplier = match[2] ? VIEW_MULTIPLIER[match[2].toLowerCase()]! : 1
  return Math.round(value * multiplier)
}

function mapVideoHit(r: any): SearchHit {
  return {
    title: r.title ?? r.url ?? '',
    url: r.url ?? '',
    description: r.description,
    thumbnail_url: r.thumbnail?.src,
    duration: r.video?.duration,
    publisher: r.video?.publisher ?? r.video?.creator,
    published_at: r.page_age ?? r.age,
    view_count: parseViews(r.video?.views),
    source: r.url ? safeHostname(r.url) : undefined,
  }
}

function buildOutput(
  hits: SearchHit[],
  input: SearchInput,
  start: number,
): ProviderOutput {
  return {
    hits: applyDomainFilters(hits, input),
    providerName: 'brave',
    durationSeconds: (performance.now() - start) / 1000,
  }
}

export const braveProvider: SearchProvider = {
  name: 'brave',

  isConfigured() {
    return Boolean(getBraveApiKey())
  },

  async search(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    const data = await braveRequest('web', input, signal)
    const hits = (data.web?.results ?? []).map(mapWebHit)
    return buildOutput(hits, input, start)
  },

  async searchImages(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    const data = await braveRequest('images', input, signal)
    const hits: SearchHit[] = (data.results ?? []).map(mapImageHit).filter(hit => hit.url)
    return buildOutput(hits, input, start)
  },

  async searchVideos(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    const data = await braveRequest('videos', input, signal)
    const hits: SearchHit[] = (data.results ?? []).map(mapVideoHit).filter(hit => hit.url)
    return buildOutput(hits, input, start)
  },
}
