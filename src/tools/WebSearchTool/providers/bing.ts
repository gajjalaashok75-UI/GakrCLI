/**
 * Bing Web Search API provider.
 *   web     GET {base}/v7.0/search?q=...
 *   images  GET {base}/v7.0/images/search?q=...
 *   videos  GET {base}/v7.0/videos/search?q=...
 * Auth: Ocp-Apim-Subscription-Key: <key>
 *
 * The same subscription covers the image and video endpoints, so
 * ImageSearchTool/VideoSearchTool use them when a Bing key is configured.
 */

import { getBingApiKey, getBingBaseUrl } from '../../webToolsConfig.js'
import type { SearchHit, SearchInput, SearchProvider } from './types.js'
import {
  applyDomainFilters,
  getMaxResults,
  safeHostname,
  type ProviderOutput,
} from './types.js'

type BingEndpoint = 'web' | 'images' | 'videos'

const ENDPOINT_PATH: Record<BingEndpoint, string> = {
  web: '/v7.0/search',
  images: '/v7.0/images/search',
  videos: '/v7.0/videos/search',
}

async function bingRequest(
  endpoint: BingEndpoint,
  input: SearchInput,
  signal?: AbortSignal,
): Promise<any> {
  const apiKey = getBingApiKey()
  if (!apiKey) {
    throw new Error('Bing is not configured. Set an API key in /web-tools or BING_API_KEY.')
  }

  const url = new URL(`${getBingBaseUrl()}${ENDPOINT_PATH[endpoint]}`)
  url.searchParams.set('q', input.query)
  url.searchParams.set('count', String(getMaxResults(input)))

  const res = await fetch(url.toString(), {
    headers: { 'Ocp-Apim-Subscription-Key': apiKey },
    signal,
  })

  if (!res.ok) {
    throw new Error(
      `Bing ${endpoint} search error ${res.status}: ${await res.text().catch(() => '')}`,
    )
  }

  return res.json()
}

/**
 * Bing reports video length as an ISO-8601 duration ("PT4M13S"). Convert it to
 * the `m:ss` / `h:mm:ss` form the video tools print.
 */
export function isoDurationToClock(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
    raw.trim(),
  )
  if (!match) return undefined
  const [, days, hours, minutes, seconds] = match
  const total =
    Number(days ?? 0) * 86_400 +
    Number(hours ?? 0) * 3_600 +
    Number(minutes ?? 0) * 60 +
    Number(seconds ?? 0)
  if (total <= 0) return undefined
  const pad = (value: number) => String(value).padStart(2, '0')
  const h = Math.floor(total / 3_600)
  const m = Math.floor((total % 3_600) / 60)
  const s = total % 60
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

function mapWebHit(r: any): SearchHit {
  return {
    title: r.name ?? '',
    url: r.url ?? '',
    description: r.snippet,
    source: r.displayUrl,
  }
}

function mapImageHit(r: any): SearchHit {
  const pageUrl: string | undefined = r.hostPageUrl
  const imageUrl: string | undefined = r.contentUrl
  return {
    title: r.name ?? pageUrl ?? imageUrl ?? '',
    url: pageUrl ?? imageUrl ?? '',
    image_url: imageUrl,
    thumbnail_url: r.thumbnailUrl,
    width: r.width,
    height: r.height,
    source: r.hostPageDisplayUrl ?? (pageUrl ? safeHostname(pageUrl) : undefined),
  }
}

function mapVideoHit(r: any): SearchHit {
  const pageUrl: string | undefined = r.hostPageUrl
  return {
    title: r.name ?? pageUrl ?? '',
    url: pageUrl ?? r.contentUrl ?? '',
    description: r.description,
    thumbnail_url: r.thumbnailUrl,
    duration: isoDurationToClock(r.duration),
    publisher: r.publisher?.[0]?.name ?? r.creator?.name,
    published_at: r.datePublished,
    view_count: typeof r.viewCount === 'number' ? r.viewCount : undefined,
    source: pageUrl ? safeHostname(pageUrl) : undefined,
  }
}

function buildOutput(
  hits: SearchHit[],
  input: SearchInput,
  start: number,
): ProviderOutput {
  return {
    hits: applyDomainFilters(hits, input),
    providerName: 'bing',
    durationSeconds: (performance.now() - start) / 1000,
  }
}

export const bingProvider: SearchProvider = {
  name: 'bing',

  isConfigured() {
    return Boolean(getBingApiKey())
  },

  async search(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    const data = await bingRequest('web', input, signal)
    const hits = (data.webPages?.value ?? []).map(mapWebHit)
    return buildOutput(hits, input, start)
  },

  async searchImages(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    const data = await bingRequest('images', input, signal)
    const hits: SearchHit[] = (data.value ?? []).map(mapImageHit).filter(hit => hit.url)
    return buildOutput(hits, input, start)
  },

  async searchVideos(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    const data = await bingRequest('videos', input, signal)
    const hits: SearchHit[] = (data.value ?? []).map(mapVideoHit).filter(hit => hit.url)
    return buildOutput(hits, input, start)
  },
}
