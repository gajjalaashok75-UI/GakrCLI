/**
 * HTTP helpers shared by the keyless search backends.
 *
 * Every request goes out with a browser-like header set, a rotated Chromium
 * profile and a hard timeout. Client hints are only sent for Chromium
 * profiles — Firefox and Safari do not send `sec-ch-ua`, and mixing the two
 * makes a request look synthetic.
 */

import he from 'he'
import { withWebSearchTimeout } from '../providers/timeout.js'

export const FREE_FETCH_TIMEOUT_MS = 8000

interface AgentProfile {
  userAgent: string
  platform: string
  clientHints?: string
  mobile: string
}

const AGENTS: AgentProfile[] = [
  {
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: '"Windows"',
    clientHints: '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    mobile: '?0',
  },
  {
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    platform: '"macOS"',
    clientHints: '"Google Chrome";v="130", "Chromium";v="130", "Not_A Brand";v="24"',
    mobile: '?0',
  },
  {
    userAgent:
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
    platform: '"Linux"',
    clientHints: '"Google Chrome";v="129", "Chromium";v="129", "Not_A Brand";v="24"',
    mobile: '?0',
  },
  {
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 Edg/129.0.0.0',
    platform: '"Windows"',
    clientHints: '"Microsoft Edge";v="129", "Chromium";v="129", "Not_A Brand";v="24"',
    mobile: '?0',
  },
]

// Round-robin rather than random: providers run in parallel, so consecutive
// requests get distinct profiles instead of occasionally colliding on one.
let agentCursor = 0

export function nextAgentProfile(): AgentProfile {
  const profile = AGENTS[agentCursor % AGENTS.length]!
  agentCursor = (agentCursor + 1) % AGENTS.length
  return profile
}

export interface HeaderOptions {
  accept?: string
  referer?: string
  headers?: Record<string, string>
}

export interface FetchTextOptions extends HeaderOptions {
  providerName: string
  signal?: AbortSignal
  timeoutMs?: number
}

export interface TextResponse {
  status: number
  ok: boolean
  body: string
  finalUrl: string
}

function buildHeaders(
  agent: AgentProfile,
  options: HeaderOptions,
): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': agent.userAgent,
    Accept:
      options.accept ??
      'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Cache-Control': 'no-cache',
    Pragma: 'no-cache',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': options.referer ? 'same-origin' : 'none',
    'Sec-Fetch-User': '?1',
    ...(agent.clientHints
      ? {
          'sec-ch-ua': agent.clientHints,
          'sec-ch-ua-mobile': agent.mobile,
          'sec-ch-ua-platform': agent.platform,
        }
      : {}),
    ...(options.referer ? { Referer: options.referer } : {}),
    ...options.headers,
  }
  return headers
}

/** Browser-like header set for callers that do their own `fetch`. */
export function browserHeaders(options: HeaderOptions = {}): Record<string, string> {
  return buildHeaders(nextAgentProfile(), options)
}

export async function fetchText(
  url: string,
  options: FetchTextOptions,
): Promise<TextResponse> {
  return withWebSearchTimeout(
    async signal => {
      const res = await fetch(url, {
        headers: buildHeaders(nextAgentProfile(), options),
        redirect: 'follow',
        signal,
      })
      return {
        status: res.status,
        ok: res.ok,
        body: await res.text(),
        finalUrl: res.url,
      }
    },
    options.signal,
    {
      providerName: options.providerName,
      timeoutMs: options.timeoutMs ?? FREE_FETCH_TIMEOUT_MS,
    },
  )
}

export async function fetchJson(
  url: string,
  options: FetchTextOptions,
): Promise<any> {
  const res = await fetchText(url, {
    ...options,
    accept: 'application/json, text/javascript, */*; q=0.01',
    headers: {
      'Sec-Fetch-Dest': 'empty',
      'Sec-Fetch-Mode': 'cors',
      ...options.headers,
    },
  })
  if (!res.ok) {
    throw new Error(
      `${options.providerName} search error ${res.status}: ${res.body.slice(0, 200)}`,
    )
  }
  try {
    return JSON.parse(res.body)
  } catch {
    throw new Error(`${options.providerName} returned a non-JSON response`)
  }
}

/**
 * True when a response is a block / rate-limit page rather than results.
 * DuckDuckGo answers scraped requests with 202 plus an "anomaly" page; Bing
 * and the JSON endpoints answer 403/429.
 */
export function isBlockedResponse(status: number, body: string): boolean {
  if (status === 202 || status === 403 || status === 429 || status === 503) {
    return true
  }
  return /anomaly in the request|unusual traffic|requests too quickly|are you a robot|verify you are human|detected automated/i.test(
    body,
  )
}

export function decodeEntities(text: string): string {
  return he.decode(text)
}

export function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

/** Extract the JSON object that starts at `startIndex` by balancing braces. */
export function extractBalancedJson(
  text: string,
  startIndex: number,
): string | undefined {
  const start = text.indexOf('{', startIndex)
  if (start === -1) return undefined

  let depth = 0
  let inString = false
  let escaped = false

  for (let i = start; i < text.length; i++) {
    const char = text[i]!

    if (inString) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        inString = false
      }
      continue
    }

    if (char === '"') {
      inString = true
    } else if (char === '{') {
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, i + 1)
    }
  }

  return undefined
}

function decodeBase64Url(value: string): string | undefined {
  try {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
    return Buffer.from(normalized, 'base64').toString('utf8')
  } catch {
    return undefined
  }
}

/**
 * Resolve a Bing result href. Organic results are wrapped as
 * `https://www.bing.com/ck/a?...&u=a1<base64url of the target>`.
 */
export function resolveBingUrl(rawHref: string): string | undefined {
  const href = decodeEntities(rawHref.trim())
  if (!href) return undefined

  let parsed: URL
  try {
    parsed = new URL(href, 'https://www.bing.com')
  } catch {
    return undefined
  }

  const isBingHost =
    parsed.hostname === 'bing.com' || parsed.hostname.endsWith('.bing.com')

  if (isBingHost) {
    const wrapped = parsed.searchParams.get('u')
    if (!wrapped || !wrapped.startsWith('a1')) return undefined
    const target = decodeBase64Url(wrapped.slice(2))
    if (!target) return undefined
    try {
      const url = new URL(target)
      return url.protocol === 'http:' || url.protocol === 'https:'
        ? url.toString()
        : undefined
    } catch {
      return undefined
    }
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  return parsed.toString()
}

/** Normalize `HH:MM:SS` / `MM:SS` / `SS` to the shortest `M:SS` or `H:MM:SS` form. */
export function formatDuration(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const parts = raw.split(':').map(part => Number(part))
  if (parts.length === 0 || parts.some(part => !Number.isFinite(part))) {
    return raw
  }
  const total = parts.reduce((acc, part) => acc * 60 + part, 0)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (value: number) => String(value).padStart(2, '0')
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${minutes}:${pad(seconds)}`
}

export function durationSeconds(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const parts = raw.split(':').map(part => Number(part))
  if (parts.length === 0 || parts.some(part => !Number.isFinite(part))) {
    return undefined
  }
  return parts.reduce((acc, part) => acc * 60 + part, 0)
}

export function safeHostname(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    return new URL(url).hostname
  } catch {
    return undefined
  }
}
