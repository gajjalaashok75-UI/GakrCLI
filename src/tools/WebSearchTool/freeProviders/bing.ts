/**
 * Bing keyless backend — the public result pages, not the paid Web Search API.
 *
 *   web     https://www.bing.com/search?q=...
 *   images  https://www.bing.com/images/search?q=...   (`m` attribute JSON)
 *   videos  https://www.bing.com/videos/search?q=...   (`vrhm` attribute JSON)
 *
 * The pages are server-rendered, so plain GET plus a browser header set is
 * enough. Organic web results are wrapped in a `/ck/a?...&u=a1<base64>` hop
 * that has to be unwrapped to get the destination URL.
 */

import {
  decodeEntities,
  formatDuration,
  isBlockedResponse,
  resolveBingUrl,
  safeHostname,
  stripTags,
  fetchText,
} from './http.js'
import type {
  FreeHit,
  FreeSearchOptions,
  FreeSearchProvider,
} from './types.js'

const RATE_LIMIT_MESSAGE = 'Bing is rate-limiting this network'

function platformOf(url: string): string | undefined {
  const host = safeHostname(url)
  if (!host) return undefined
  if (host.includes('youtube.com') || host.includes('youtu.be')) return 'YouTube'
  if (host.includes('vimeo.com')) return 'Vimeo'
  if (host.includes('dailymotion.com')) return 'Dailymotion'
  if (host.includes('facebook.com')) return 'Facebook'
  if (host.includes('ted.com')) return 'TED'
  if (host.includes('twitch.tv')) return 'Twitch'
  return undefined
}

function parseJsonAttributes(
  html: string,
  attribute: string,
): Array<Record<string, unknown>> {
  const entries: Array<Record<string, unknown>> = []
  const pattern = new RegExp(`\\b${attribute}="([^"]+)"`, 'g')

  for (const match of html.matchAll(pattern)) {
    try {
      const parsed = JSON.parse(decodeEntities(match[1]!))
      if (parsed && typeof parsed === 'object') {
        entries.push(parsed as Record<string, unknown>)
      }
    } catch {
      // A malformed attribute should not discard the rest of the page.
    }
  }

  return entries
}

export function parseBingWebResults(html: string, limit: number): FreeHit[] {
  const hits: FreeHit[] = []

  for (const block of html.split(/<li class="b_algo"/).slice(1)) {
    const anchor = /<h2[^>]*>[\s\S]*?<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(
      block,
    )
    if (!anchor) continue

    const url = resolveBingUrl(anchor[1]!)
    const title = stripTags(anchor[2]!)
    if (!url || !title) continue

    const paragraph = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block)
    const snippet = paragraph
      ? stripTags(paragraph[1]!.replace(/<a\b[^>]*b_algoReadMore[\s\S]*?<\/a>/gi, ''))
      : ''

    hits.push({
      title,
      url,
      ...(snippet ? { snippet } : {}),
      source: safeHostname(url),
      provider: 'bing-html',
    })
    if (hits.length >= limit) break
  }

  return hits
}

export function parseBingImageResults(html: string, limit: number): FreeHit[] {
  const hits: FreeHit[] = []

  for (const entry of parseJsonAttributes(html, 'm')) {
    const imageUrl = typeof entry.murl === 'string' ? entry.murl : undefined
    if (!imageUrl) continue

    const pageUrl =
      typeof entry.purl === 'string' && entry.purl ? entry.purl : imageUrl
    const title =
      (typeof entry.t === 'string' && entry.t) ||
      (typeof entry.desc === 'string' && entry.desc) ||
      safeHostname(pageUrl) ||
      imageUrl

    hits.push({
      title,
      url: pageUrl,
      image_url: imageUrl,
      thumbnail_url:
        typeof entry.turl === 'string' && entry.turl ? entry.turl : imageUrl,
      ...(typeof entry.desc === 'string' && entry.desc !== title
        ? { snippet: entry.desc }
        : {}),
      source: safeHostname(pageUrl),
      provider: 'bing-html',
    })
    if (hits.length >= limit) break
  }

  return hits
}

export function parseBingVideoResults(html: string, limit: number): FreeHit[] {
  const hits: FreeHit[] = []
  const pattern = /\bvrhm="([^"]+)"/g
  let previousEnd = 0

  for (const match of html.matchAll(pattern)) {
    const index = match.index ?? 0
    const preceding = html.slice(previousEnd, index)
    previousEnd = index + match[0].length

    let entry: Record<string, unknown>
    try {
      entry = JSON.parse(decodeEntities(match[1]!)) as Record<string, unknown>
    } catch {
      continue
    }

    const url = typeof entry.murl === 'string' ? entry.murl : undefined
    const title = typeof entry.vt === 'string' ? entry.vt : undefined
    if (!url || !title) continue

    const channelMatches = [
      ...preceding.matchAll(/class="mc_vtvc_meta_row_channel"[^>]*>([^<]*)</g),
    ]
    const channel = channelMatches.at(-1)?.[1]?.trim()
    const thumbnailId =
      typeof entry.thid === 'string' && entry.thid
        ? `https://tse1.mm.bing.net/th?id=${entry.thid}&pid=Api`
        : undefined

    hits.push({
      title,
      url,
      duration: formatDuration(
        typeof entry.du === 'string' ? entry.du : undefined,
      ),
      thumbnail_url: thumbnailId,
      image_url: thumbnailId,
      publisher: channel || undefined,
      published_on: platformOf(url),
      provider: 'bing-html',
    })
    if (hits.length >= limit) break
  }

  return hits
}

async function fetchBing(
  path: string,
  query: string,
  options: FreeSearchOptions,
): Promise<string> {
  const url = new URL(`https://www.bing.com${path}`)
  url.searchParams.set('q', query)
  url.searchParams.set('count', String(Math.min(50, options.limit)))
  url.searchParams.set('setlang', 'en')

  const res = await fetchText(url.toString(), {
    providerName: 'bing',
    signal: options.signal,
    referer: 'https://www.bing.com/',
  })

  if (isBlockedResponse(res.status, res.body)) {
    throw new Error(RATE_LIMIT_MESSAGE)
  }
  if (!res.ok) {
    throw new Error(`Bing search error ${res.status}`)
  }
  return res.body
}

export const bingFreeProvider: FreeSearchProvider = {
  // `bing-html` keeps it distinct from the paid Bing API provider in results.
  name: 'bing-html',

  async searchWeb(query, options) {
    const html = await fetchBing('/search', query, options)
    return parseBingWebResults(html, options.limit)
  },

  async searchImages(query, options) {
    const html = await fetchBing('/images/search', query, options)
    return parseBingImageResults(html, options.limit)
  },

  async searchVideos(query, options) {
    // The runner applies the duration filter, so ask for extra candidates.
    const request = options.duration
      ? { ...options, limit: options.limit * 3 }
      : options
    const html = await fetchBing('/videos/search', query, request)
    return parseBingVideoResults(html, request.limit)
  },
}
