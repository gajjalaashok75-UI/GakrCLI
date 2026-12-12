/**
 * DuckDuckGo provider — keyless fallback for the auto chain.
 *
 * The previous implementation used `duck-duck-scrape`, whose POST request is
 * answered with the "anomaly in the request" block page on most networks. This
 * implementation scrapes DuckDuckGo's own HTML endpoints over plain GET, which
 * do not trigger that block:
 *
 *   https://html.duckduckgo.com/html/?q=...
 *   https://lite.duckduckgo.com/lite/?q=...   (fallback when the first is blocked)
 *
 * Both endpoints return server-rendered results, so no SDK or browser is needed.
 */

import he from 'he'
import type { SearchHit, SearchInput, SearchProvider } from './types.js'
import {
  applyDomainFilters,
  DEFAULT_MAX_RESULTS,
  getMaxResults,
  type ProviderOutput,
} from './types.js'

const HTML_ENDPOINT = 'https://html.duckduckgo.com/html/'
const LITE_ENDPOINT = 'https://lite.duckduckgo.com/lite/'

function summarize(message: string): string {
  const flat = message.replace(/\s+/g, ' ').trim()
  return flat.length > 160 ? `${flat.slice(0, 157)}…` : flat
}

const DDG_RATE_LIMIT_HINT =
  'DuckDuckGo is rate-limiting this network. Configure a search backend with ' +
  'one of: FIRECRAWL_API_KEY, TAVILY_API_KEY, EXA_API_KEY, BRAVE_API_KEY, ' +
  'BING_API_KEY — or retry later.'

const DDG_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
} as const

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

const RESULT_A_CLASS = /\bresult__a\b/
const RESULT_LINK_CLASS = /\bresult-link\b/
const SNIPPET_CLASS = /\bresult[-_]{0,2}snippet\b/

const HREF_RE = /\bhref\s*=\s*["']([^"']*)["']/i
const TAG_RE = /<[^>]*>/g

/** Strip markup and decode entities from an HTML fragment. */
function cleanText(html: string): string {
  return he
    .decode(html.replace(TAG_RE, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Resolve a DuckDuckGo result href to the destination URL.
 * DDG wraps every hit as `//duckduckgo.com/l/?uddg=<encoded target>`.
 * Returns undefined for DDG-internal links (ads, redirect helpers, settings).
 */
export function resolveDuckDuckGoUrl(rawHref: string): string | undefined {
  const href = he.decode(rawHref.trim())
  if (!href) return undefined

  let parsed: URL
  try {
    parsed = new URL(href, 'https://duckduckgo.com')
  } catch {
    return undefined
  }

  const isDuckDuckGoHost =
    parsed.hostname === 'duckduckgo.com' || parsed.hostname.endsWith('.duckduckgo.com')

  if (isDuckDuckGoHost) {
    const redirected = parsed.searchParams.get('uddg')
    if (!redirected) return undefined
    try {
      const target = new URL(redirected)
      return target.protocol === 'http:' || target.protocol === 'https:'
        ? target.toString()
        : undefined
    } catch {
      return undefined
    }
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  return parsed.toString()
}

interface RawAnchor {
  href: string
  title: string
  start: number
  end: number
}

/** Extract title anchors (by class) together with their offsets in the page. */
function findAnchors(html: string, classPattern: RegExp): RawAnchor[] {
  const anchorRe = /<a\b[^>]*>([\s\S]*?)<\/a>/gi
  const anchors: RawAnchor[] = []

  for (const match of html.matchAll(anchorRe)) {
    const openTag = match[0].slice(0, match[0].indexOf('>') + 1)
    const classMatch = /\bclass\s*=\s*["']([^"']*)["']/i.exec(openTag)
    if (!classMatch || !classPattern.test(classMatch[1] ?? '')) continue

    const hrefMatch = HREF_RE.exec(openTag)
    if (!hrefMatch) continue

    const title = cleanText(match[1] ?? '')
    if (!title) continue

    anchors.push({
      href: hrefMatch[1] ?? '',
      title,
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
    })
  }

  return anchors
}

/** Find the snippet closest after the anchor (still inside the same result). */
function findSnippet(slice: string): string | undefined {
  const snippetRe = /<(a|td|div)\b[^>]*>([\s\S]*?)<\/\1>/gi
  for (const match of slice.matchAll(snippetRe)) {
    const openTag = match[0].slice(0, match[0].indexOf('>') + 1)
    const classMatch = /\bclass\s*=\s*["']([^"']*)["']/i.exec(openTag)
    if (!classMatch || !SNIPPET_CLASS.test(classMatch[1] ?? '')) continue
    const text = cleanText(match[2] ?? '')
    if (text) return text
  }
  return undefined
}

function parseAnchors(
  html: string,
  classPattern: RegExp,
  limit = DEFAULT_MAX_RESULTS,
): SearchHit[] {
  const anchors = findAnchors(html, classPattern)
  const hits: SearchHit[] = []
  const seen = new Set<string>()

  for (let i = 0; i < anchors.length; i++) {
    const anchor = anchors[i]!
    const url = resolveDuckDuckGoUrl(anchor.href)
    if (!url || seen.has(url)) continue
    seen.add(url)

    const nextStart = anchors[i + 1]?.start ?? html.length
    const description = findSnippet(html.slice(anchor.end, nextStart))

    hits.push({ title: anchor.title, url, description })
    if (hits.length >= limit) break
  }

  return hits
}

/** Parse the desktop HTML endpoint (`html.duckduckgo.com`). */
export function parseDuckDuckGoHtml(
  html: string,
  limit = DEFAULT_MAX_RESULTS,
): SearchHit[] {
  return parseAnchors(html, RESULT_A_CLASS, limit)
}

/** Parse the lighter endpoint (`lite.duckduckgo.com`). */
export function parseDuckDuckGoLite(
  html: string,
  limit = DEFAULT_MAX_RESULTS,
): SearchHit[] {
  return parseAnchors(html, RESULT_LINK_CLASS, limit)
}

/** True when the page is DDG's block / anomaly page instead of results. */
export function isDuckDuckGoBlocked(status: number, html: string): boolean {
  if (status === 202 || status === 429 || status === 403) return true
  return /anomaly in the request|unusual traffic|making requests too quickly|if this error persists/i.test(
    html,
  )
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

interface Endpoint {
  name: string
  url: string
  parse: (html: string, limit: number) => SearchHit[]
}

function endpointsFor(query: string): Endpoint[] {
  const q = encodeURIComponent(query)
  return [
    {
      name: 'duckduckgo',
      url: `${HTML_ENDPOINT}?q=${q}`,
      parse: parseDuckDuckGoHtml,
    },
    {
      name: 'duckduckgo-lite',
      url: `${LITE_ENDPOINT}?q=${q}`,
      parse: parseDuckDuckGoLite,
    },
  ]
}

export const duckduckgoProvider: SearchProvider = {
  name: 'duckduckgo',

  isConfigured() {
    // Keyless fallback — always available.
    return true
  },

  async search(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    const limit = getMaxResults(input)
    let lastErr: unknown
    let fetched = false

    for (const endpoint of endpointsFor(input.query)) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

      try {
        const res = await fetch(endpoint.url, {
          headers: DDG_HEADERS,
          redirect: 'follow',
          signal,
        })
        const html = await res.text()

        if (isDuckDuckGoBlocked(res.status, html)) {
          throw new Error(DDG_RATE_LIMIT_HINT)
        }
        if (!res.ok) {
          throw new Error(
            `DuckDuckGo search error ${res.status}: ${html.slice(0, 200)}`,
          )
        }

        fetched = true
        const hits = applyDomainFilters(endpoint.parse(html, limit), input)
        if (hits.length > 0) {
          return {
            hits,
            providerName: 'duckduckgo',
            durationSeconds: (performance.now() - start) / 1000,
          }
        }
      } catch (err) {
        if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw new DOMException('Aborted', 'AbortError')
        }
        lastErr = err
      }
    }

    // At least one endpoint answered but returned no usable hits. That is an
    // empty result set — unless the other endpoint failed first, in which case
    // the failure reason would otherwise be lost and the empty page would look
    // like a genuine zero-result query.
    if (fetched) {
      return {
        hits: [],
        providerName: 'duckduckgo',
        durationSeconds: (performance.now() - start) / 1000,
        ...(lastErr instanceof Error
          ? { notice: `DuckDuckGo returned no usable hits: ${summarize(lastErr.message)}` }
          : {}),
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error(DDG_RATE_LIMIT_HINT)
  },
}
