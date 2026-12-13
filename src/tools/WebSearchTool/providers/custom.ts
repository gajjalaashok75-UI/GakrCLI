/**
 * Custom search endpoint provider.
 *
 * Talks to any JSON search API: a self-hosted SearXNG, a SerpAPI account, or a
 * private endpoint. Configured from `/web-tools` → Custom; every value also
 * falls back to the WEB_* environment variables this adapter has always read,
 * so existing shell setups keep working.
 *
 * Supported knobs:
 *   preset        searxng | serpapi (fills url/method/auth/extraction defaults)
 *   url           endpoint, may contain {query} to put the query in the path
 *   method        GET (default) | POST
 *   queryParam    query-string parameter name (default: q)
 *   jsonPath      dotted path to the result array in the response
 *   params        extra static query parameters, as a JSON object
 *   headers       extra request headers, as "Name: value; Name2: value2"
 *   bodyTemplate  POST body template, may contain {query}
 *   apiKey        credential, sent in a header or as a query parameter
 *   authHeader    header to send the credential in ("" disables auth)
 *   authScheme    prefix before the credential ("" sends it bare)
 *   timeoutSec    per-attempt timeout
 *
 * ## Guardrails
 *
 * This adapter is a generic outbound HTTP client, so the risky knobs are
 * constrained:
 *
 * 1. HTTPS only, unless WEB_CUSTOM_ALLOW_HTTP=true
 * 2. Private / loopback / link-local / CGNAT / multicast / reserved literals
 *    blocked, unless WEB_CUSTOM_ALLOW_PRIVATE=true (needed for a local SearXNG)
 * 3. The hostname is resolved once, blocked when any answer is private, and
 *    the socket is then opened to that exact address (`lookup` pinning). A DNS
 *    answer that changes between the check and the connection cannot steer the
 *    request inward, and TLS still verifies the certificate against the
 *    hostname because SNI and the Host header stay the original name.
 * 4. Redirects are followed manually (max 5) and every hop is re-validated with
 *    the same protocol, address and DNS rules; credential headers are dropped
 *    when a hop changes origin
 * 5. Header names restricted to an allowlist, unless
 *    WEB_CUSTOM_ALLOW_ARBITRARY_HEADERS=true; names must be valid tokens and
 *    values reject CR/LF
 * 6. POST bodies capped at 300 KB (WEB_CUSTOM_MAX_BODY_KB); responses are read
 *    with a 5 MB cap
 * 7. Per-attempt timeout (WEB_CUSTOM_TIMEOUT_SEC), one retry on 5xx/network
 * 8. A one-time warning naming the endpoint, so outbound traffic is never silent
 */

import { lookup } from 'dns/promises'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import zlib from 'node:zlib'
import { createCombinedAbortSignal } from '../../../utils/combinedAbortSignal.js'
import { getCustomSearchSettings } from '../../webToolsConfig.js'
import type { SearchHit, SearchInput, SearchProvider } from './types.js'
import {
  applyDomainFilters,
  getMaxResults,
  safeHostname,
  type ProviderOutput,
} from './types.js'

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

export interface CustomSearchPreset {
  /** Endpoint used when the user does not set one. */
  urlTemplate?: string
  queryParam: string
  method?: 'GET' | 'POST'
  authHeader?: string
  authScheme?: string
  /** Send the credential as this query parameter instead of a header. */
  authQueryParam?: string
  jsonPath?: string
  responseAdapter?: (data: any) => SearchHit[]
}

export const CUSTOM_SEARCH_PRESETS: Record<string, CustomSearchPreset> = {
  searxng: {
    // SearXNG runs on the user's own host, so there is no sane default URL —
    // the URL is required and a missing one produces an explicit error.
    queryParam: 'q',
    jsonPath: 'results',
    responseAdapter(data: any) {
      return (data?.results ?? []).map((r: any) => ({
        title: r?.title ?? r?.url ?? '',
        url: r?.url ?? '',
        description: r?.content,
        source: r?.engine ?? r?.source ?? safeHostname(r?.url),
      }))
    },
  },
  serpapi: {
    urlTemplate: 'https://serpapi.com/search.json',
    queryParam: 'q',
    // SerpAPI authenticates with an api_key query parameter on every plan.
    authQueryParam: 'api_key',
    responseAdapter(data: any) {
      return (data?.organic_results ?? []).map((r: any) => ({
        title: r?.title ?? '',
        url: r?.link ?? '',
        description: r?.snippet,
        source: r?.displayed_link ?? safeHostname(r?.link),
      }))
    },
  },
}

export function getCustomSearchPresetNames(): string[] {
  return Object.keys(CUSTOM_SEARCH_PRESETS)
}

// ---------------------------------------------------------------------------
// Limits and allowlists
// ---------------------------------------------------------------------------

const DEFAULT_MAX_BODY_KB = 300
const DEFAULT_TIMEOUT_SECONDS = 30
const MAX_TIMEOUT_SECONDS = 300
/** A search response is a few KB; anything this large is not a result list. */
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024
const MAX_DESCRIPTION_CHARS = 400

/** Header names accepted without WEB_CUSTOM_ALLOW_ARBITRARY_HEADERS. */
export const SAFE_HEADER_NAMES: ReadonlySet<string> = new Set([
  'accept',
  'accept-encoding',
  'accept-language',
  'authorization',
  'cache-control',
  'content-type',
  'if-modified-since',
  'if-none-match',
  'ocp-apim-subscription-key',
  'user-agent',
  'x-api-key',
  'x-subscription-token',
  'x-tenant-id',
])

// ---------------------------------------------------------------------------
// Address classification (SSRF guard)
// ---------------------------------------------------------------------------

function ipv4DottedToInt(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null
    const octet = Number(part)
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null
    value = value * 256 + octet
  }
  return value >>> 0
}

function isPrivateIPv4Int(value: number): boolean {
  const a = (value >>> 24) & 0xff
  const b = (value >>> 16) & 0xff
  const c = (value >>> 8) & 0xff
  if (a === 0) return true // 0.0.0.0/8 "this network"
  if (a === 10) return true // 10.0.0.0/8
  if (a === 100 && (b & 0xc0) === 0x40) return true // 100.64.0.0/10 CGNAT
  if (a === 127) return true // loopback
  if (a === 169 && b === 254) return true // link-local, cloud metadata
  if (a === 172 && (b & 0xf0) === 0x10) return true // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24 IETF assignments
  if (a === 192 && b === 168) return true // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 benchmarking
  if (a >= 224) return true // 224.0.0.0/4 multicast, 240.0.0.0/4 reserved
  return false
}

/** Parse an IPv6 literal (brackets and zone id optional) into 16 bytes. */
function parseIPv6(input: string): Uint8Array | null {
  let text = input.split('%')[0] ?? ''
  if (text === '') return null

  let trailingV4: [number, number, number, number] | null = null
  const v4 = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/)
  if (v4) {
    const value = ipv4DottedToInt(v4[2]!)
    if (value === null) return null
    trailingV4 = [
      (value >>> 24) & 0xff,
      (value >>> 16) & 0xff,
      (value >>> 8) & 0xff,
      value & 0xff,
    ]
    text = v4[1]!.replace(/:$/, '')
    if (text === '') text = '::'
  }

  const halves = text.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0]!.split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1]!.split(':') : []

  const groupsNeeded = 8 - (trailingV4 ? 2 : 0)
  if (halves.length === 1 && left.length !== groupsNeeded) return null
  if (halves.length === 2 && left.length + right.length > groupsNeeded) return null

  const fill = halves.length === 2 ? groupsNeeded - left.length - right.length : 0
  const groups = [...left, ...Array(fill).fill('0'), ...right]

  const bytes = new Uint8Array(16)
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i]!
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null
    const value = parseInt(group, 16)
    bytes[i * 2] = (value >>> 8) & 0xff
    bytes[i * 2 + 1] = value & 0xff
  }
  if (trailingV4) {
    const offset = groups.length * 2
    bytes[offset] = trailingV4[0]
    bytes[offset + 1] = trailingV4[1]
    bytes[offset + 2] = trailingV4[2]
    bytes[offset + 3] = trailingV4[3]
  }
  return bytes
}

function isPrivateIPv6(bytes: Uint8Array): boolean {
  let loopbackCandidate = true
  for (let i = 0; i < 15; i++) {
    if (bytes[i] !== 0) {
      loopbackCandidate = false
      break
    }
  }
  if (loopbackCandidate && bytes[15] === 1) return true // ::1
  if (bytes.every(byte => byte === 0)) return true // ::

  let mapped = true
  for (let i = 0; i < 10; i++) {
    if (bytes[i] !== 0) {
      mapped = false
      break
    }
  }
  if (mapped && bytes[10] === 0xff && bytes[11] === 0xff) {
    const v4 = ((bytes[12]! << 24) | (bytes[13]! << 16) | (bytes[14]! << 8) | bytes[15]!) >>> 0
    return isPrivateIPv4Int(v4)
  }

  let compatible = true
  for (let i = 0; i < 12; i++) {
    if (bytes[i] !== 0) {
      compatible = false
      break
    }
  }
  if (compatible) {
    const v4 = ((bytes[12]! << 24) | (bytes[13]! << 16) | (bytes[14]! << 8) | bytes[15]!) >>> 0
    if (v4 !== 0 && v4 !== 1) return isPrivateIPv4Int(v4)
  }

  if ((bytes[0]! & 0xfe) === 0xfc) return true // fc00::/7 unique local
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true // fe80::/10
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0xc0) return true // fec0::/10
  return false
}

/**
 * True for loopback, private, link-local and other reserved literals.
 *
 * `new URL()` has already normalized numeric/short/hex/octal IPv4 to dotted
 * quad and bracketed IPv6 to compressed form, so callers pass `url.hostname`.
 */
export function isPrivateHostname(hostname: string): boolean {
  // `localhost.` and `127.0.0.1.` are the same host as the dotless form.
  const normalized = hostname.replace(/\.+$/, '')
  if (/^localhost$/i.test(normalized)) return true
  const unwrapped =
    normalized.startsWith('[') && normalized.endsWith(']')
      ? normalized.slice(1, -1)
      : normalized

  const v4 = ipv4DottedToInt(unwrapped)
  if (v4 !== null) return isPrivateIPv4Int(v4)

  if (unwrapped.includes(':')) {
    const bytes = parseIPv6(unwrapped)
    if (bytes) return isPrivateIPv6(bytes)
  }
  return false
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface ResolvedCustomSearchConfig {
  presetName?: string
  preset?: CustomSearchPreset
  urlTemplate: string
  queryParam: string
  method: 'GET' | 'POST'
  jsonPath?: string
  params: Record<string, string>
  headers: Record<string, string>
  bodyTemplate?: string
  apiKey?: string
  authHeader?: string
  authScheme?: string
  timeoutSec: number
  maxBodyKb: number
  allowHttp: boolean
  allowPrivate: boolean
  allowArbitraryHeaders: boolean
}

function parseParams(raw: string | undefined): Record<string, string> {
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(
      `Custom search params must be a JSON object, but "${raw.slice(0, 80)}" is not valid JSON.`,
    )
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Custom search params must be a JSON object of query parameters.')
  }
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (value === null || value === undefined) continue
    if (typeof value === 'object') {
      throw new Error(
        `Custom search params["${key}"] must be a string or number, not ${Array.isArray(value) ? 'an array' : 'an object'}.`,
      )
    }
    out[key] = String(value)
  }
  return out
}

/** `"Name: value; Name2: value2"` → header map. Values may contain colons. */
export function parseHeaderString(raw: string | undefined): Record<string, string> {
  if (!raw) return {}
  const out: Record<string, string> = {}
  for (const pair of raw.split(';')) {
    const separator = pair.indexOf(':')
    if (separator <= 0) continue
    const name = pair.slice(0, separator).trim()
    const value = pair.slice(separator + 1).trim()
    if (name) out[name] = value
  }
  return out
}

export function resolveCustomSearchConfig(
  settings = getCustomSearchSettings(),
): ResolvedCustomSearchConfig {
  const presetName = settings.preset?.trim().toLowerCase() || undefined
  const preset = presetName ? CUSTOM_SEARCH_PRESETS[presetName] : undefined
  if (presetName && !preset) {
    throw new Error(
      `Unknown custom search preset "${presetName}". Valid presets: ${getCustomSearchPresetNames().join(', ')}.`,
    )
  }

  const method = (settings.method ?? preset?.method ?? 'GET').trim().toUpperCase()
  if (method !== 'GET' && method !== 'POST') {
    throw new Error(`Custom search method must be GET or POST (got "${settings.method}").`)
  }

  const urlTemplate = settings.url?.trim() || preset?.urlTemplate || ''

  return {
    presetName,
    preset,
    urlTemplate,
    queryParam: settings.queryParam ?? preset?.queryParam ?? 'q',
    method,
    jsonPath: settings.jsonPath ?? preset?.jsonPath,
    params: parseParams(settings.params),
    headers: parseHeaderString(settings.headers),
    bodyTemplate: settings.bodyTemplate,
    apiKey: settings.apiKey,
    authHeader: settings.authHeader,
    authScheme: settings.authScheme,
    timeoutSec: Math.min(
      Math.max(Math.trunc(settings.timeoutSec ?? DEFAULT_TIMEOUT_SECONDS), 1),
      MAX_TIMEOUT_SECONDS,
    ),
    maxBodyKb: settings.maxBodyKb ?? DEFAULT_MAX_BODY_KB,
    allowHttp: settings.allowHttp,
    allowPrivate: settings.allowPrivate,
    allowArbitraryHeaders: settings.allowArbitraryHeaders,
  }
}

/** True when enough configuration exists to attempt a request. */
export function hasCustomSearchConfig(
  settings = getCustomSearchSettings(),
): boolean {
  return Boolean(settings.preset?.trim() || settings.url?.trim())
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export function validateCustomSearchUrl(
  urlString: string,
  options: { allowHttp: boolean; allowPrivate: boolean },
): URL {
  let parsed: URL
  try {
    parsed = new URL(urlString)
  } catch {
    throw new Error(
      `Custom search URL is not a valid URL: ${urlString.slice(0, 120)}`,
    )
  }

  const allowedProtocols = options.allowHttp ? ['http:', 'https:'] : ['https:']
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new Error(
      options.allowHttp
        ? `Custom search URL must use http:// or https:// (got ${parsed.protocol}).`
        : `Custom search URL must use https:// (got ${parsed.protocol}). ` +
            'Set WEB_CUSTOM_ALLOW_HTTP=true to override (not recommended).',
    )
  }

  if (parsed.username || parsed.password) {
    throw new Error(
      'Custom search URL must not embed credentials. Set the API key and auth header in /web-tools instead.',
    )
  }

  if (!options.allowPrivate && isPrivateHostname(parsed.hostname)) {
    throw new Error(
      `Custom search URL targets a private or reserved address (${parsed.hostname}). ` +
        'This is blocked by default to prevent SSRF. ' +
        'Set WEB_CUSTOM_ALLOW_PRIVATE=true to allow it (needed for a local SearXNG).',
    )
  }

  return parsed
}

type HostResolver = (hostname: string) => Promise<string[]>

const resolveHostname: HostResolver = async hostname => {
  const entries = await lookup(hostname, { all: true, verbatim: true })
  return entries.map(entry => entry.address)
}

export interface PinnedAddress {
  address: string
  family: 4 | 6
}

/**
 * Resolve the endpoint once, reject a private answer, and return the address
 * the socket must be opened to.
 *
 * The returned address is pinned: the connection uses it directly instead of
 * resolving the name again, so a DNS answer that changes between this check and
 * the connection (a rebinding attack) cannot steer the request inward.
 *
 * An IP literal is not resolved at all — `new URL()` has already normalized it,
 * so the literal is the address.
 */
export async function resolvePinnedAddress(
  url: URL,
  options: { allowPrivate: boolean },
  resolve: HostResolver = resolveHostname,
): Promise<PinnedAddress> {
  const literal = url.hostname.replace(/^\[|\]$/g, '')
  const literalFamily = isIP(literal)

  if (literalFamily !== 0) {
    if (!options.allowPrivate && isPrivateHostname(literal)) {
      throw new PermanentCustomSearchError(
        `Custom search URL targets a private or reserved address (${literal}). ` +
          'This is blocked by default to prevent SSRF. ' +
          'Set WEB_CUSTOM_ALLOW_PRIVATE=true to allow it.',
      )
    }
    return { address: literal, family: literalFamily === 6 ? 6 : 4 }
  }

  let addresses: string[]
  try {
    addresses = await resolve(url.hostname)
  } catch {
    throw new Error(`Custom search host could not be resolved: ${url.hostname}`)
  }
  if (addresses.length === 0) {
    throw new Error(`Custom search host resolved to no addresses: ${url.hostname}`)
  }

  const blocked = options.allowPrivate
    ? undefined
    : addresses.find(address => isPrivateHostname(address))
  if (blocked) {
    throw new PermanentCustomSearchError(
      `Custom search host ${url.hostname} resolves to a private or reserved address (${blocked}). ` +
        'This is blocked by default to prevent SSRF. ' +
        'Set WEB_CUSTOM_ALLOW_PRIVATE=true to allow it.',
    )
  }

  const pinned = addresses[0]!
  return { address: pinned, family: isIP(pinned) === 6 ? 6 : 4 }
}

/** Test seam: replace DNS resolution, or trust a local self-signed CA. */
interface CustomSearchTestTransport {
  resolve?: HostResolver
  ca?: string | Buffer
}

let testTransport: CustomSearchTestTransport = {}

export function setCustomSearchTransportForTesting(
  next: CustomSearchTestTransport,
): void {
  testTransport = next
}

/** RFC 9110 token: what a header name may contain. */
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

/**
 * Resolve a `Location` header against the current URL and validate the result.
 * Relative targets are allowed; anything that is not http(s) or that points at
 * a private address is rejected.
 */
export function resolveRedirectTarget(
  currentUrl: string,
  location: string,
  options: { allowHttp: boolean; allowPrivate: boolean },
): URL {
  let next: URL
  try {
    next = new URL(location, currentUrl)
  } catch {
    throw new Error(
      `Custom search redirect has an invalid Location header: ${location.slice(0, 120)}`,
    )
  }
  return validateCustomSearchUrl(next.toString(), options)
}

export function validateHeaderName(name: string, allowArbitrary: boolean): void {
  if (!HEADER_NAME_RE.test(name)) {
    throw new Error(`Header "${name}" is not a valid header name.`)
  }
  if (allowArbitrary) return
  if (!SAFE_HEADER_NAMES.has(name.toLowerCase())) {
    throw new Error(
      `Header "${name}" is not in the safe allowlist. ` +
        `Allowed: ${[...SAFE_HEADER_NAMES].join(', ')}. ` +
        'Set WEB_CUSTOM_ALLOW_ARBITRARY_HEADERS=true to override.',
    )
  }
}

function validateHeaderValue(name: string, value: string): void {
  if (/[\r\n]/.test(value)) {
    throw new Error(`Header "${name}" has an invalid value (contains a line break).`)
  }
}

// ---------------------------------------------------------------------------
// Request construction
// ---------------------------------------------------------------------------

export function buildAuthHeaders(
  config: ResolvedCustomSearchConfig,
): Record<string, string> {
  const { apiKey, authHeader, authScheme, preset } = config
  if (!apiKey) return {}
  // Explicit opt-out: `WEB_AUTH_HEADER=""` or an empty field in /web-tools.
  if (authHeader === '') return {}
  // Query-parameter auth (e.g. SerpAPI) sends no header unless overridden.
  if (preset?.authQueryParam && authHeader === undefined) return {}

  const headerName = authHeader ?? preset?.authHeader ?? 'Authorization'
  const scheme =
    authScheme !== undefined ? authScheme : (preset?.authScheme ?? 'Bearer')
  return { [headerName]: scheme ? `${scheme} ${apiKey}` : apiKey }
}

export interface CustomSearchRequest {
  url: string
  init: {
    method: 'GET' | 'POST'
    headers: Record<string, string>
    body?: string
  }
}

/**
 * Substitute the query into a POST body template.
 *
 * A template that looks like JSON gets a JSON-escaped query, so a query with
 * quotes or newlines cannot produce a malformed body; anything else (a form
 * body, a plain text body) gets the raw query.
 */
export function renderBodyTemplate(template: string, query: string): string {
  const isJson = /^\s*[[{]/.test(template)
  const value = isJson ? JSON.stringify(query).slice(1, -1) : query
  return template.replace(/\{query\}/g, value)
}

export function buildCustomSearchRequest(
  config: ResolvedCustomSearchConfig,
  query: string,
): CustomSearchRequest {
  if (!config.urlTemplate) {
    throw new Error(
      config.presetName === 'searxng'
        ? 'SearXNG needs the URL of your instance. Set it in /web-tools → Custom (or WEB_SEARCH_API=https://searx.example.com/search).'
        : 'Custom search has no URL. Set one in /web-tools → Custom (or WEB_SEARCH_API).',
    )
  }

  const hasQueryPlaceholder = config.urlTemplate.includes('{query}')
  const rendered = hasQueryPlaceholder
    ? config.urlTemplate.replace(/\{query\}/g, encodeURIComponent(query))
    : config.urlTemplate

  const url = validateCustomSearchUrl(rendered, {
    allowHttp: config.allowHttp,
    allowPrivate: config.allowPrivate,
  })

  for (const [key, value] of Object.entries(config.params)) {
    url.searchParams.set(key, value)
  }
  if (!hasQueryPlaceholder) {
    url.searchParams.set(config.queryParam, query)
  }
  if (config.preset?.authQueryParam) {
    if (!config.apiKey) {
      throw new Error(
        `Custom search preset "${config.presetName}" needs an API key ` +
          `(sent as ?${config.preset.authQueryParam}=). Set it in /web-tools → Custom (or WEB_KEY).`,
      )
    }
    url.searchParams.set(config.preset.authQueryParam, config.apiKey)
  }

  const authHeaders = buildAuthHeaders(config)
  for (const name of Object.keys(authHeaders)) {
    if (!HEADER_NAME_RE.test(name)) {
      throw new Error(`Auth header "${name}" is not a valid header name.`)
    }
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...authHeaders,
  }
  for (const [name, value] of Object.entries(config.headers)) {
    validateHeaderName(name, config.allowArbitraryHeaders)
    validateHeaderValue(name, value)
    headers[name] = value
  }

  const init: CustomSearchRequest['init'] = { method: config.method, headers }

  if (config.method === 'POST') {
    if (!Object.keys(headers).some(name => name.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/json'
    }
    const body = config.bodyTemplate
      ? renderBodyTemplate(config.bodyTemplate, query)
      : JSON.stringify({ [config.queryParam]: query })
    const maxBytes = config.maxBodyKb * 1024
    if (Buffer.byteLength(body) > maxBytes) {
      throw new Error(
        `Custom search POST body is ${Buffer.byteLength(body)} bytes, over the ${maxBytes}-byte limit. ` +
          'Raise WEB_CUSTOM_MAX_BODY_KB if the endpoint really needs a larger body.',
      )
    }
    init.body = body
  }

  return { url: url.toString(), init }
}

// ---------------------------------------------------------------------------
// Response extraction
// ---------------------------------------------------------------------------

const ARRAY_KEYS = [
  'results',
  'items',
  'data',
  'web',
  'organic_results',
  'hits',
  'entries',
]

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

function describeHit(node: any): string | undefined {
  const raw = firstString(node?.description, node?.snippet, node?.content, node?.summary)
  if (!raw) return undefined
  const text = raw.replace(/\s+/g, ' ').trim()
  return text.length > MAX_DESCRIPTION_CHARS
    ? `${text.slice(0, MAX_DESCRIPTION_CHARS - 1)}…`
    : text
}

export function normalizeHit(node: any): SearchHit | null {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return null
  const title = firstString(node.title, node.name, node.heading)
  const url = firstString(node.url, node.link, node.href)
  if (!url && !title) return null
  return {
    title: title ?? url ?? '',
    url: url ?? '',
    description: describeHit(node),
    source: url ? safeHostname(url) : undefined,
    published_at: firstString(node.published_at, node.publishedAt, node.date),
  }
}

function walkJsonPath(obj: any, path: string): any {
  let current = obj
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined
    current = current[segment]
  }
  return current
}

function collectHits(node: any): SearchHit[] {
  if (!node) return []
  if (Array.isArray(node)) {
    return node.map(normalizeHit).filter((hit): hit is SearchHit => hit !== null)
  }
  if (typeof node === 'object') {
    const hits: SearchHit[] = []
    for (const value of Object.values(node)) hits.push(...collectHits(value))
    return hits
  }
  return []
}

/**
 * Pull hits out of an arbitrary JSON response.
 *
 * `jsonPath` wins when set. Otherwise the shapes common to search APIs are
 * tried (`results`, `items`, `data`, `organic_results`, …), and an object
 * wrapper around one of them is unwrapped.
 */
export function extractHits(raw: any, jsonPath?: string): SearchHit[] {
  if (jsonPath) return collectHits(walkJsonPath(raw, jsonPath))
  if (Array.isArray(raw)) return collectHits(raw)
  if (!raw || typeof raw !== 'object') return []

  for (const key of ARRAY_KEYS) {
    const value = raw[key]
    if (Array.isArray(value)) return collectHits(value)
    if (value && typeof value === 'object') {
      const nested = collectHits(value)
      if (nested.length > 0) return nested
    }
  }
  return []
}

// ---------------------------------------------------------------------------
// Fetch with one retry
// ---------------------------------------------------------------------------

let auditLogged = false

/** One warning per process: the endpoint is named so traffic is never silent. */
function auditCustomSearch(url: string): void {
  if (auditLogged) return
  auditLogged = true
  console.warn(
    `[web-search] Custom search provider is active. Outbound requests go to ${safeHostname(url) ?? url}. Ensure this endpoint is trusted.`,
  )
}

/** Visible for tests: reset the one-time audit warning. */
export function resetCustomSearchAuditForTesting(): void {
  auditLogged = false
}

function isRetryableStatus(status: number | undefined): boolean {
  return status === undefined || status >= 500
}

/** A response that will not improve on retry: bad content, oversized body. */
class PermanentCustomSearchError extends Error {}

/** A failure that would repeat identically: policy blocks and TLS errors. */
function isPermanentError(err: Error): boolean {
  if (err instanceof PermanentCustomSearchError) return true
  const code = (err as NodeJS.ErrnoException).code ?? ''
  return /CERT|TLS|SSL|UNABLE_TO_VERIFY/i.test(code)
}

const MAX_REDIRECTS = 5
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308])

/** Credential-bearing headers that must not follow a cross-origin redirect. */
const CREDENTIAL_HEADERS: ReadonlySet<string> = new Set([
  'authorization',
  'cookie',
  'ocp-apim-subscription-key',
  'x-api-key',
  'x-subscription-token',
  'x-tenant-id',
])

function withoutCredentialHeaders(
  headers: Record<string, string>,
  config: ResolvedCustomSearchConfig,
): Record<string, string> {
  const authName = (config.authHeader ?? config.preset?.authHeader)?.toLowerCase()
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase()
    if (CREDENTIAL_HEADERS.has(lower) || lower === authName) continue
    out[name] = value
  }
  return out
}

/** A vendor that echoes the request URL must not put the key in an error. */
function redactSecrets(text: string, apiKey: string | undefined): string {
  if (!apiKey || apiKey.length < 4) return text
  return text.split(apiKey).join('***')
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

/** Inflate a body, with the same 5 MB cap applied to the decompressed size. */
function decodeBody(raw: Buffer, encoding: string): string {
  const normalized = encoding.trim().toLowerCase()
  const limits = { maxOutputLength: MAX_RESPONSE_BYTES }

  if (normalized === '' || normalized === 'identity') {
    return new TextDecoder().decode(raw)
  }

  try {
    if (normalized === 'gzip' || normalized === 'x-gzip') {
      return new TextDecoder().decode(zlib.gunzipSync(raw, limits))
    }
    if (normalized === 'deflate') {
      try {
        return new TextDecoder().decode(zlib.inflateSync(raw, limits))
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw err
        // Some servers send raw deflate without the zlib wrapper.
        return new TextDecoder().decode(zlib.inflateRawSync(raw, limits))
      }
    }
    if (normalized === 'br') {
      return new TextDecoder().decode(zlib.brotliDecompressSync(raw, limits))
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
      throw new PermanentCustomSearchError(
        `Custom search response is over the ${MAX_RESPONSE_BYTES}-byte limit after decompression.`,
      )
    }
    throw new PermanentCustomSearchError(
      `Custom search response could not be decoded (content-encoding: ${normalized}).`,
    )
  }

  throw new PermanentCustomSearchError(
    `Custom search response uses an unsupported content-encoding: ${normalized}.`,
  )
}

/** Read a response body, aborting the read once it exceeds `maxBytes`. */
function readBody(response: http.IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const declared = Number(headerValue(response.headers['content-length']) ?? 0)
    if (Number.isFinite(declared) && declared > maxBytes) {
      response.destroy()
      rejectPromise(
        new PermanentCustomSearchError(
          `Custom search response is ${declared} bytes, over the ${maxBytes}-byte limit.`,
        ),
      )
      return
    }

    const chunks: Buffer[] = []
    let total = 0
    let finished = false

    const fail = (err: Error) => {
      if (finished) return
      finished = true
      response.destroy()
      rejectPromise(err)
    }

    response.on('data', (chunk: Buffer) => {
      if (finished) return
      total += chunk.length
      if (total > maxBytes) {
        fail(
          new PermanentCustomSearchError(
            `Custom search response is over the ${maxBytes}-byte limit.`,
          ),
        )
        return
      }
      chunks.push(chunk)
    })
    response.on('end', () => {
      if (finished) return
      finished = true
      try {
        resolvePromise(
          decodeBody(Buffer.concat(chunks), headerValue(response.headers['content-encoding']) ?? ''),
        )
      } catch (err) {
        rejectPromise(err instanceof Error ? err : new Error(String(err)))
      }
    })
    response.on('error', err => fail(err))
    response.on('aborted', () => fail(new Error('Custom search response was aborted')))
    response.on('close', () =>
      fail(new Error('Custom search response closed before it completed')),
    )
  })
}

interface CustomHttpResponse {
  status: number
  ok: boolean
  statusText: string
  contentType: string
  location?: string
  text: string
}

/**
 * A `lookup` that always answers with the pinned address.
 *
 * Bun asks for the array form (`{ all: true }`); Node's `net.connect` may ask
 * for a single address and family. Both are served the same pinned answer, so
 * neither can re-resolve the name.
 */
export function buildPinnedLookup(pinned: PinnedAddress) {
  return (
    _hostname: string,
    lookupOptions: { all?: boolean },
    callback: (
      err: Error | null,
      address: string | Array<{ address: string; family: number }>,
      family?: number,
    ) => void,
  ): void => {
    if (lookupOptions?.all) {
      callback(null, [{ address: pinned.address, family: pinned.family }])
      return
    }
    callback(null, pinned.address, pinned.family)
  }
}

interface PinnedRequestOptions {
  method: string
  headers: Record<string, string>
  body?: string
  signal: AbortSignal
  allowPrivate: boolean
}

/**
 * One request to one origin, with the socket pinned to the validated address.
 *
 * `lookup` replaces the resolver the socket would otherwise use, so the address
 * checked by `resolvePinnedAddress` is the address dialled. TLS verification is
 * untouched: `host`/`servername` stay the original hostname, so the certificate
 * must still be valid for it, and SNI still names it.
 */
async function pinnedRequest(
  url: URL,
  options: PinnedRequestOptions,
): Promise<CustomHttpResponse> {
  const pinned = await resolvePinnedAddress(
    url,
    { allowPrivate: options.allowPrivate },
    testTransport.resolve ?? resolveHostname,
  )

  const headers = { ...options.headers }
  if (
    options.body !== undefined &&
    !Object.keys(headers).some(name => name.toLowerCase() === 'content-length')
  ) {
    headers['Content-Length'] = String(Buffer.byteLength(options.body))
  }

  const lookupPinned = buildPinnedLookup(pinned)

  const transport = url.protocol === 'https:' ? https : http
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  // An IP literal must not be sent as SNI; Node then verifies the certificate's
  // IP SANs instead of its DNS names.
  const tlsName = isIP(hostname) === 0 ? { servername: hostname } : {}

  return await new Promise<CustomHttpResponse>((resolvePromise, rejectPromise) => {
    let settled = false
    let responded = false
    const settle = (fn: () => void) => {
      if (settled) return
      settled = true
      options.signal.removeEventListener('abort', onAbort)
      fn()
    }

    const request = transport.request(
      url,
      {
        method: options.method,
        headers,
        lookup: lookupPinned,
        // A pooled socket could have been opened under a different DNS answer,
        // which is exactly what pinning exists to prevent.
        agent: false,
        ...tlsName,
        ...(testTransport.ca ? { ca: testTransport.ca } : {}),
      },
      response => {
        responded = true
        const status = response.statusCode ?? 0
        readBody(response, MAX_RESPONSE_BYTES)
          .then(text =>
            settle(() =>
              resolvePromise({
                status,
                ok: status >= 200 && status < 300,
                statusText: response.statusMessage ?? '',
                contentType: headerValue(response.headers['content-type']) ?? 'unknown',
                location: headerValue(response.headers.location),
                text,
              }),
            ),
          )
          .catch(err =>
            settle(() => rejectPromise(err instanceof Error ? err : new Error(String(err)))),
          )
      },
    )

    function onAbort(): void {
      request.destroy(new DOMException('Aborted', 'AbortError'))
    }

    options.signal.addEventListener('abort', onAbort, { once: true })
    if (options.signal.aborted) onAbort()

    request.on('error', err => settle(() => rejectPromise(err)))
    // Bun reports a destroyed request through 'close' without an 'error', and
    // also closes the request object right after a response completes. Only the
    // first case is a failure; `readBody` settles the second.
    request.on('close', () => {
      if (responded) return
      settle(() =>
        rejectPromise(new Error('Custom search connection closed before a response')),
      )
    })
    request.end(options.body)
  })
}

function sameOrigin(a: URL, b: URL): boolean {
  return a.protocol === b.protocol && a.host === b.host
}

/**
 * Perform one request, following redirects manually so every hop is validated.
 *
 * Each hop is resolved, validated and pinned again by `pinnedRequest`, and
 * credential headers are dropped as soon as the origin changes, so a redirect
 * can neither reach a private address nor hand the API key to another host.
 */
async function requestWithRedirects(
  request: CustomSearchRequest,
  config: ResolvedCustomSearchConfig,
  signal: AbortSignal,
): Promise<CustomHttpResponse> {
  let url = new URL(request.url)
  let method = request.init.method
  let headers = { ...request.init.headers }
  let body = request.init.body

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await pinnedRequest(url, {
      method,
      headers,
      body,
      signal,
      allowPrivate: config.allowPrivate,
    })

    const location = REDIRECT_STATUSES.has(response.status)
      ? response.location
      : undefined
    if (!location) return response

    let next: URL
    try {
      next = resolveRedirectTarget(url.toString(), location, {
        allowHttp: config.allowHttp,
        allowPrivate: config.allowPrivate,
      })
    } catch (err) {
      throw new PermanentCustomSearchError(
        `Custom search redirect is not allowed: ${err instanceof Error ? err.message : String(err)}`,
      )
    }

    if (
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && method === 'POST')
    ) {
      method = 'GET'
      body = undefined
    }
    if (!sameOrigin(url, next)) {
      headers = withoutCredentialHeaders(headers, config)
    }
    url = next
  }

  throw new PermanentCustomSearchError(
    `Custom search endpoint redirected more than ${MAX_REDIRECTS} times.`,
  )
}

/** Sleep that rejects with an AbortError as soon as the caller cancels. */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise(resolve => setTimeout(resolve, ms))
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function fetchCustomSearch(
  request: CustomSearchRequest,
  config: ResolvedCustomSearchConfig,
  signal?: AbortSignal,
): Promise<any> {
  const timeoutMs = config.timeoutSec * 1000
  let lastError: Error | undefined

  for (let attempt = 0; attempt < 2; attempt++) {
    const { signal: combined, cleanup } = createCombinedAbortSignal(signal, {
      timeoutMs,
    })
    let status: number | undefined
    try {
      const res = await requestWithRedirects(request, config, combined)
      status = res.status

      if (!res.ok) {
        const detail = redactSecrets(res.text.slice(0, 200), config.apiKey)
        throw new Error(
          `Custom search error ${res.status}: ${detail || res.statusText}`,
        )
      }

      try {
        return JSON.parse(res.text)
      } catch {
        throw new PermanentCustomSearchError(
          `Custom search endpoint returned non-JSON content (content-type: ${res.contentType}): ${redactSecrets(res.text.slice(0, 120), config.apiKey)}`,
        )
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err))
      if (signal?.aborted) throw lastError
      if (combined.aborted) {
        throw new Error(`Custom search timed out after ${config.timeoutSec}s`)
      }
      if (attempt === 0 && !isPermanentError(lastError) && isRetryableStatus(status)) {
        await delay(500, signal)
        continue
      }
      throw lastError
    } finally {
      cleanup()
    }
  }

  throw lastError ?? new Error('Custom search failed with no error details.')
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export const customProvider: SearchProvider = {
  name: 'custom',

  isConfigured() {
    try {
      return hasCustomSearchConfig()
    } catch {
      return false
    }
  },

  async search(input: SearchInput, signal?: AbortSignal): Promise<ProviderOutput> {
    const start = performance.now()
    const config = resolveCustomSearchConfig()
    const request = buildCustomSearchRequest(config, input.query)
    auditCustomSearch(request.url)

    const raw = await fetchCustomSearch(request, config, signal)

    const extracted = config.preset?.responseAdapter
      ? config.preset.responseAdapter(raw)
      : extractHits(raw, config.jsonPath)

    // Every other provider drops hits without a link; a result the tool cannot
    // cite or fetch is noise.
    const hits = (extracted as SearchHit[])
      .filter(hit => hit?.url)
      .slice(0, getMaxResults(input))

    return {
      hits: applyDomainFilters(hits, input),
      providerName: 'custom',
      durationSeconds: (performance.now() - start) / 1000,
    }
  },
}
