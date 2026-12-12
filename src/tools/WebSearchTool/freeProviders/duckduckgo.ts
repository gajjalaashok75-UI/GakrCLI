/**
 * DuckDuckGo keyless backend.
 *
 * `duck-duck-scrape` POSTs to DuckDuckGo and is answered with the "anomaly in
 * the request" block page on most networks, so this backend speaks to the
 * server-rendered endpoints over plain GET instead:
 *
 *   web     https://html.duckduckgo.com/html/  → https://lite.duckduckgo.com/lite/
 *   images  https://duckduckgo.com/i.js        (needs a vqd token)
 *   videos  https://duckduckgo.com/v.js        (needs a vqd token)
 *
 * The vqd token is embedded in the search page for the matching vertical.
 */

import {
  parseDuckDuckGoHtml,
  parseDuckDuckGoLite,
} from '../providers/duckduckgo.js'
import type { SearchHit } from '../providers/types.js'
import { fetchJson, fetchText, isBlockedResponse } from './http.js'
import type {
  FreeHit,
  FreeSearchOptions,
  FreeSearchProvider,
} from './types.js'

const HTML_ENDPOINT = 'https://html.duckduckgo.com/html/'
const LITE_ENDPOINT = 'https://lite.duckduckgo.com/lite/'

const RATE_LIMIT_MESSAGE =
  'DuckDuckGo is rate-limiting this network (it answered with its block page)'

const VQD_RE = /vqd=["']?([\d-]+)/

function toFreeHits(hits: SearchHit[], provider: string): FreeHit[] {
  return hits.map(hit => ({
    title: hit.title,
    url: hit.url,
    snippet: hit.description,
    source: hit.source,
    provider,
  }))
}

async function fetchVqd(
  query: string,
  vertical: 'images' | 'videos',
  options: FreeSearchOptions,
): Promise<string> {
  const url = new URL('https://duckduckgo.com/')
  url.searchParams.set('q', query)
  url.searchParams.set('iax', vertical)
  url.searchParams.set('ia', vertical)

  const res = await fetchText(url.toString(), {
    providerName: 'duckduckgo',
    signal: options.signal,
    referer: 'https://duckduckgo.com/',
  })

  if (isBlockedResponse(res.status, res.body)) {
    throw new Error(RATE_LIMIT_MESSAGE)
  }

  const token = VQD_RE.exec(res.body)?.[1]
  if (!token) {
    throw new Error('DuckDuckGo did not return a vqd token')
  }
  return token
}

function jsonEndpoint(
  path: 'i.js' | 'v.js',
  query: string,
  token: string,
): string {
  const url = new URL(`https://duckduckgo.com/${path}`)
  url.searchParams.set('l', 'us-en')
  url.searchParams.set('o', 'json')
  url.searchParams.set('q', query)
  url.searchParams.set('vqd', token)
  url.searchParams.set('f', ',,,')
  url.searchParams.set('p', '1')
  return url.toString()
}

function pickString(item: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = item[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return undefined
}

function pickNumber(item: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = item[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return undefined
}

export const duckduckgoFreeProvider: FreeSearchProvider = {
  name: 'duckduckgo',

  async searchWeb(query, options) {
    const endpoints = [
      `${HTML_ENDPOINT}?q=${encodeURIComponent(query)}`,
      `${LITE_ENDPOINT}?q=${encodeURIComponent(query)}`,
    ]
    const parsers = [parseDuckDuckGoHtml, parseDuckDuckGoLite]
    let lastError: Error | undefined

    for (let index = 0; index < endpoints.length; index++) {
      const res = await fetchText(endpoints[index]!, {
        providerName: 'duckduckgo',
        signal: options.signal,
      })

      if (isBlockedResponse(res.status, res.body)) {
        lastError = new Error(RATE_LIMIT_MESSAGE)
        continue
      }
      if (!res.ok) {
        lastError = new Error(`DuckDuckGo search error ${res.status}`)
        continue
      }

      const hits = toFreeHits(parsers[index]!(res.body, options.limit), 'duckduckgo')
      if (hits.length > 0) return hits
    }

    if (lastError) throw lastError
    return []
  },

  async searchImages(query, options) {
    const token = await fetchVqd(query, 'images', options)
    const data = await fetchJson(jsonEndpoint('i.js', query, token), {
      providerName: 'duckduckgo',
      signal: options.signal,
      referer: 'https://duckduckgo.com/',
      headers: { 'x-requested-with': 'XMLHttpRequest' },
    })

    const results = Array.isArray(data?.results) ? data.results : []
    const hits: FreeHit[] = []

    for (const entry of results as Array<Record<string, unknown>>) {
      const imageUrl = pickString(entry, ['image'])
      const pageUrl = pickString(entry, ['url'])
      const url = pageUrl ?? imageUrl
      const title = pickString(entry, ['title'])
      if (!url || !title) continue

      hits.push({
        title,
        url,
        image_url: imageUrl,
        thumbnail_url: pickString(entry, ['thumbnail']) ?? imageUrl,
        width: pickNumber(entry, ['width']),
        height: pickNumber(entry, ['height']),
        source: pickString(entry, ['source']),
        provider: 'duckduckgo',
      })
      if (hits.length >= options.limit) break
    }

    return hits
  },

  async searchVideos(query, options) {
    const token = await fetchVqd(query, 'videos', options)
    const data = await fetchJson(jsonEndpoint('v.js', query, token), {
      providerName: 'duckduckgo',
      signal: options.signal,
      referer: 'https://duckduckgo.com/',
      headers: { 'x-requested-with': 'XMLHttpRequest' },
    })

    const results = Array.isArray(data?.results) ? data.results : []
    const hits: FreeHit[] = []

    for (const entry of results as Array<Record<string, unknown>>) {
      const url = pickString(entry, ['content', 'url'])
      const title = pickString(entry, ['title'])
      if (!url || !title) continue

      const thumbnail = pickString(entry, ['image'])
      hits.push({
        title,
        url,
        snippet: pickString(entry, ['description']),
        duration: pickString(entry, ['duration']),
        thumbnail_url: thumbnail,
        image_url: thumbnail,
        published_at: pickString(entry, ['published']),
        publisher: pickString(entry, ['publisher']),
        published_on: pickString(entry, ['publishedOn']),
        view_count: pickNumber(entry, ['viewCount']),
        embed_url: pickString(entry, ['embed_url', 'embedUrl']),
        provider: 'duckduckgo',
      })
      if (hits.length >= options.limit) break
    }

    return hits
  },
}
