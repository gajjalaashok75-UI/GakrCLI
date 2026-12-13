/**
 * Provider registry and selection logic.
 *
 * The backend is chosen from `/web-tools` (settings.webSearchAdapter) or the
 * WEB_SEARCH_PROVIDER env var (env wins):
 *
 *   "auto"      (default) — every configured provider in priority order,
 *                           falling through to the next one on failure
 *   "firecrawl" | "tavily" | "exa" | "you" | "jina" | "brave" | "bing"
 *               | "mojeek" | "linkup"
 *               — that provider, falling back to the keyless backends
 *   "custom"    — the user's own endpoint (never part of auto mode)
 *   "ddg"       — DuckDuckGo only
 *
 * Auto mode follows `webSearchOrder` from `/web-tools` (Shift+↑/↓ reorders),
 * which defaults to the order of `API_PROVIDERS` below. Custom endpoints are
 * excluded from auto mode on purpose: an arbitrary URL should be chosen
 * explicitly, not picked up because a key happens to be set.
 *
 * Every model provider (Anthropic, Codex/OpenAI shims, NVIDIA NIM, …) uses the
 * same chain. Search backends are never chosen based on the model provider.
 *
 * Two keyless backends end every chain: DuckDuckGo, then Bing's public result
 * page. Both scrape server-rendered HTML, so they cost nothing and need no key.
 * DuckDuckGo goes first because it has the better index; Bing answers when
 * DuckDuckGo serves its rate-limit page.
 */

import {
  getWebSearchAdapterSetting,
  getWebSearchOrder,
} from '../../webToolsConfig.js'
import { runKeylessWebSearch } from '../communityPort.js'
import { withWebSearchTimeout } from './timeout.js'
import type {
  ProviderOutput,
  SearchHit,
  SearchInput,
  SearchProvider,
} from './types.js'

import { bingProvider } from './bing.js'
import { bingHtmlProvider } from './bingHtml.js'
import { braveProvider } from './brave.js'
import { customProvider } from './custom.js'
import { duckduckgoProvider } from './duckduckgo.js'
import { exaProvider } from './exa.js'
import { firecrawlProvider } from './firecrawl.js'
import { jinaProvider } from './jina.js'
import { linkupProvider } from './linkup.js'
import { mojeekProvider } from './mojeek.js'
import { tavilyProvider } from './tavily.js'
import { youProvider } from './you.js'

export type { SearchHit, SearchInput, SearchProvider, ProviderOutput } from './types.js'
export { applyDomainFilters, hostMatchesDomain, safeHostname } from './types.js'
export { duckduckgoProvider } from './duckduckgo.js'

// ---------------------------------------------------------------------------
// All registered providers — order matters for auto mode
// ---------------------------------------------------------------------------
// Priority: firecrawl → tavily → exa → you → jina → brave → bing → mojeek →
// linkup → ddg → bing-html.
// Brave sits ahead of Bing because it runs an independent index and has a
// usable free tier; Bing's hosted API was sunsetted for new users in 2025.
// Mojeek and Linkup come last among the keyed providers: both are keyed-only
// and have smaller allowances, so they add coverage without spending the
// faster vendors' quota first. The two keyless HTML backends come last.

const API_PROVIDERS: SearchProvider[] = [
  firecrawlProvider,
  tavilyProvider,
  exaProvider,
  youProvider,
  jinaProvider,
  braveProvider,
  bingProvider,
  mojeekProvider,
  linkupProvider,
]

const KEYLESS_PROVIDERS: SearchProvider[] = [duckduckgoProvider, bingHtmlProvider]

// `custom` is registered in PROVIDER_BY_NAME but deliberately absent from
// API_PROVIDERS and KEYLESS_PROVIDERS: an arbitrary endpoint is chosen
// explicitly, never picked up by auto mode.

const PROVIDER_BY_NAME: Record<string, SearchProvider> = {
  firecrawl: firecrawlProvider,
  tavily: tavilyProvider,
  exa: exaProvider,
  you: youProvider,
  jina: jinaProvider,
  brave: braveProvider,
  bing: bingProvider,
  mojeek: mojeekProvider,
  linkup: linkupProvider,
  ddg: duckduckgoProvider,
  'bing-html': bingHtmlProvider,
  custom: customProvider,
}

export type ProviderMode = 'auto' | keyof typeof PROVIDER_BY_NAME

export function getAvailableProviders(): SearchProvider[] {
  return [...getConfiguredApiProviders(), ...KEYLESS_PROVIDERS]
}

/**
 * Providers that need a key and have one configured, in auto-mode priority
 * order. A provider missing from `webSearchOrder` (added after the order was
 * saved, or dropped by a stale settings file) still runs, at the end.
 */
export function getConfiguredApiProviders(): SearchProvider[] {
  const ordered: SearchProvider[] = []
  const included = new Set<string>()

  for (const name of getWebSearchOrder()) {
    const provider = PROVIDER_BY_NAME[name]
    if (!provider || included.has(provider.name)) continue
    included.add(provider.name)
    if (provider.isConfigured()) ordered.push(provider)
  }

  for (const provider of API_PROVIDERS) {
    if (included.has(provider.name)) continue
    included.add(provider.name)
    if (provider.isConfigured()) ordered.push(provider)
  }

  return ordered
}

export type MediaKind = 'image' | 'video'

/**
 * Configured keyed providers that implement the media endpoint for `kind`,
 * in auto-mode priority order. Firecrawl/Tavily have no video API, so video
 * search falls back to Brave and Bing plus the keyless backends.
 */
export function getKeyedMediaProviders(kind: MediaKind): SearchProvider[] {
  return getConfiguredApiProviders().filter(
    provider =>
      typeof (kind === 'image' ? provider.searchImages : provider.searchVideos) ===
        'function',
  )
}

export interface MediaSearchOutput {
  hits: SearchHit[]
  /** Providers that answered with at least one hit. */
  providers: string[]
  /** `provider: message` entries for providers that threw. */
  errors: string[]
}

/**
 * Query every configured keyed media backend in parallel and concatenate the
 * hits. Unlike `runSearch`, one slow or broken vendor does not decide the
 * result: the callers merge these hits with the keyless backends.
 */
export async function runKeyedMediaSearch(
  kind: MediaKind,
  input: SearchInput,
  signal?: AbortSignal,
): Promise<MediaSearchOutput> {
  const providers = getKeyedMediaProviders(kind)
  if (providers.length === 0) return { hits: [], providers: [], errors: [] }

  const settled = await Promise.allSettled(
    providers.map(provider => {
      const run = kind === 'image' ? provider.searchImages! : provider.searchVideos!
      return withWebSearchTimeout(
        combinedSignal => run.call(provider, input, combinedSignal),
        signal,
        { providerName: provider.name },
      )
    }),
  )

  const hits: SearchHit[] = []
  const answered: string[] = []
  const errors: string[] = []

  settled.forEach((result, index) => {
    const name = providers[index]!.name
    if (result.status === 'fulfilled') {
      if (result.value.hits.length > 0) {
        answered.push(name)
        hits.push(...result.value.hits.map(hit => ({ ...hit, provider: name })))
      }
      return
    }
    const message =
      result.reason instanceof Error ? result.reason.message : String(result.reason)
    errors.push(`${name}: ${message}`)
  })

  return { hits, providers: answered, errors }
}

export function getProviderMode(): ProviderMode {
  const raw =
    process.env.WEB_SEARCH_PROVIDER?.trim() || getWebSearchAdapterSetting() || 'auto'
  // `/web-tools` uses the display name for DuckDuckGo; the registry key is "ddg".
  const normalized = raw === 'duckduckgo' ? 'ddg' : raw
  if (normalized === 'auto' || normalized in PROVIDER_BY_NAME) {
    return normalized as ProviderMode
  }
  return 'auto'
}

/**
 * Returns the list of providers to try, in order.
 * - Auto → every configured provider, then the keyless backends
 * - Explicit keyless mode → that backend only
 * - Explicit keyed mode → that provider (when configured), then the keyless backends
 */
export function getProviderChain(mode: ProviderMode): SearchProvider[] {
  if (mode === 'auto') {
    return getAvailableProviders()
  }

  const selected = PROVIDER_BY_NAME[mode]
  if (!selected) return KEYLESS_PROVIDERS
  if (KEYLESS_PROVIDERS.includes(selected)) return [selected]
  return selected.isConfigured()
    ? [selected, ...KEYLESS_PROVIDERS]
    : KEYLESS_PROVIDERS
}

/** Errors worth falling back to DuckDuckGo for: limits, quota, billing, auth. */
export function isQuotaOrBillingError(err: Error): boolean {
  const msg = err.message.toLowerCase()
  if (/\b(401|402|403|429)\b/.test(msg)) return true
  return /quota|rate.?limit|too many requests|insufficient|billing|credit|payment required|unauthorized|forbidden|out of (?:credits|funds)/.test(
    msg,
  )
}

function summarizeError(err: Error): string {
  const msg = err.message.replace(/\s+/g, ' ').trim()
  return msg.length > 160 ? `${msg.slice(0, 157)}…` : msg
}

function isAuthError(err: Error): boolean {
  const msg = err.message.toLowerCase()
  if (/\b(401|403)\b/.test(msg)) return true
  return /unauthorized|forbidden|invalid api key|api key (?:is )?(?:missing|invalid)/.test(msg)
}

/** User-facing explanation of an automatic provider fallback. */
export function buildFallbackNotice(
  failedProvider: string,
  error: Error,
  usedProvider: string,
): string {
  const reason = isAuthError(error)
    ? `rejected its API key (${summarizeError(error)})`
    : isQuotaOrBillingError(error)
      ? `hit its limit or has a billing problem: ${summarizeError(error)}`
      : `failed: ${summarizeError(error)}`
  return `${failedProvider} ${reason} Fell back to ${usedProvider}.`
}

/**
 * Run a search using the configured provider chain.
 *
 * Fallback is always automatic: a failing provider in the chain is skipped and
 * the next one is tried. When a fallback happens, the result carries a
 * `notice` explaining which provider failed and which one answered, so the
 * user is told when a provider hit its limit.
 *
 * The keyless backends are queried in parallel (one round-trip, merged and
 * ranked) whenever more than one of them is in the chain. A single explicit
 * keyless selection still runs alone, because the user asked for that backend.
 */
export async function runSearch(
  input: SearchInput,
  signal?: AbortSignal,
): Promise<ProviderOutput> {
  const mode = getProviderMode()
  const chain = getProviderChain(mode)

  if (chain.length === 0) {
    throw new Error(
      `No search providers available for mode "${mode}". Check your env vars.`,
    )
  }

  const failures: Array<{ provider: string; error: Error }> = []
  let preNotice: string | undefined

  // Explicit mode with no key: the chain is keyless alone, but the user
  // should still be told why their selection was not used.
  if (mode !== 'auto') {
    const selected = PROVIDER_BY_NAME[mode]
    if (selected && !KEYLESS_PROVIDERS.includes(selected) && !selected.isConfigured()) {
      preNotice =
        selected.name === 'custom'
          ? 'custom is not configured (set its endpoint in /web-tools → Custom). Using DuckDuckGo and Bing instead.'
          : `${selected.name} is not configured (set its API key in /web-tools). Using DuckDuckGo and Bing instead.`
    }
  }

  const finish = (output: ProviderOutput): ProviderOutput => {
    if (failures.length > 0) {
      const first = failures[0]!
      output.notice = buildFallbackNotice(
        first.provider,
        first.error,
        output.providerName,
      )
    } else if (preNotice) {
      output.notice = preNotice
    }
    return output
  }

  const runOne = async (provider: SearchProvider): Promise<ProviderOutput> =>
    withWebSearchTimeout(
      combinedSignal => provider.search(input, combinedSignal),
      signal,
      { providerName: provider.name },
    )

  const recordFailure = (provider: string, err: unknown): void => {
    const error = err instanceof Error ? err : new Error(String(err))
    // Cancellation must stop immediately — don't fall through to other providers
    if (error.name === 'AbortError' || signal?.aborted) throw error
    failures.push({ provider, error })
    console.error(`[web-search] ${provider} failed: ${error.message}`)
  }

  const keyed = chain.filter(provider => !KEYLESS_PROVIDERS.includes(provider))
  const keyless = chain.filter(provider => KEYLESS_PROVIDERS.includes(provider))

  for (const provider of keyed) {
    try {
      return finish(await runOne(provider))
    } catch (err) {
      recordFailure(provider.name, err)
    }
  }

  if (keyless.length === 1) {
    const provider = keyless[0]!
    try {
      return finish(await runOne(provider))
    } catch (err) {
      recordFailure(provider.name, err)
    }
  } else if (keyless.length > 1) {
    const names = keyless.map(provider => provider.name)
    try {
      return finish(
        await withWebSearchTimeout(
          combinedSignal => runKeylessFanOut(input, combinedSignal, names),
          signal,
          { providerName: names.join('+') },
        ),
      )
    } catch (err) {
      recordFailure(names.join(' + '), err)
    }
  }

  // Every provider in the chain failed
  const lastErr = failures[failures.length - 1]?.error
  if (!lastErr) throw new Error('All search providers failed with no error details.')
  if (failures.length === 1) throw lastErr
  throw new Error(
    `All ${failures.length} search providers failed:\n` +
    failures
      .map((f, i) => `  ${i + 1}. ${f.provider}: ${summarizeError(f.error)}`)
      .join('\n'),
  )
}

/**
 * Query every keyless backend in parallel and merge the hits.
 *
 * The merged result names the backends that actually answered, so a blocked
 * DuckDuckGo shows up as `bing-html` instead of an empty set. When every
 * backend fails, the individual `backend: message` entries are combined into
 * one error so the caller can report why the whole stage produced nothing.
 */
async function runKeylessFanOut(
  input: SearchInput,
  signal: AbortSignal | undefined,
  queriedNames: string[],
): Promise<ProviderOutput> {
  const start = performance.now()
  const outcome = await runKeylessWebSearch({
    query: input.query,
    max_results: input.num_results,
    allowed_domains: input.allowed_domains,
    blocked_domains: input.blocked_domains,
    signal,
  })

  const hits: SearchHit[] = outcome.hits.map(hit => ({
    title: hit.title,
    url: hit.url,
    description: hit.snippet,
    source: hit.source,
    provider: hit.provider,
    thumbnail_url: hit.thumbnail_url,
    image_url: hit.image_url,
    width: hit.width,
    height: hit.height,
    duration: hit.duration,
    published_at: hit.published_at,
    publisher: hit.publisher,
    view_count: hit.view_count,
    embed_url: hit.embed_url,
  }))

  const answered = Array.from(
    new Set(hits.map(hit => hit.provider).filter((name): name is string => Boolean(name))),
  )

  // Nothing came back and every backend threw: report the combined failure
  // rather than pretending the query simply had no results.
  if (
    hits.length === 0 &&
    outcome.errors.length > 0 &&
    outcome.errors.length >= outcome.queried.length
  ) {
    throw new Error(Array.from(new Set(outcome.errors)).join('; '))
  }

  let notice: string | undefined
  if (hits.length > 0 && outcome.errors.length > 0) {
    const failed = outcome.queried.filter(name =>
      outcome.errors.some(entry => entry.startsWith(`${name}: `)),
    )
    if (failed.length > 0) {
      const first = failed[0]!
      const reason = outcome.errors
        .find(entry => entry.startsWith(`${first}: `))!
        .slice(first.length + 2)
      notice = buildFallbackNotice(
        first,
        new Error(reason),
        (answered.length > 0 ? answered : queriedNames).join('+'),
      )
    }
  }

  return {
    hits,
    providerName: (answered.length > 0 ? answered : queriedNames).join('+'),
    durationSeconds: (performance.now() - start) / 1000,
    ...(notice ? { notice } : {}),
  }
}
