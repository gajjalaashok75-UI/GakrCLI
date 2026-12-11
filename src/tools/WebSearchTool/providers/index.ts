/**
 * Provider registry and selection logic.
 *
 * The backend is chosen from `/web-tools` (settings.webSearchAdapter) or the
 * WEB_SEARCH_PROVIDER env var (env wins):
 *
 *   "auto"      (default) — every configured provider in priority order,
 *                           falling through to the next one on failure
 *   "firecrawl" | "tavily" | "exa" | "brave" | "bing"
 *               — that provider, falling back to DuckDuckGo when it fails
 *                 (rate limit, quota/billing, network, …)
 *   "ddg"       — DuckDuckGo only
 *
 * Every model provider (Anthropic, Codex/OpenAI shims, NVIDIA NIM, …) uses the
 * same chain. Search backends are never chosen based on the model provider.
 *
 * DuckDuckGo needs no API key, is always available, and is the last link in
 * every chain — so it is the fallback when no provider key is configured, and
 * when every configured provider fails.
 */

import { getWebSearchAdapterSetting } from '../../webToolsConfig.js'
import { withWebSearchTimeout } from './timeout.js'
import type { ProviderOutput, SearchInput, SearchProvider } from './types.js'

import { bingProvider } from './bing.js'
import { braveProvider } from './brave.js'
import { duckduckgoProvider } from './duckduckgo.js'
import { exaProvider } from './exa.js'
import { firecrawlProvider } from './firecrawl.js'
import { tavilyProvider } from './tavily.js'

export type { SearchHit, SearchInput, SearchProvider, ProviderOutput } from './types.js'
export { applyDomainFilters, hostMatchesDomain, safeHostname } from './types.js'
export { duckduckgoProvider } from './duckduckgo.js'

// ---------------------------------------------------------------------------
// All registered providers — order matters for auto mode
// ---------------------------------------------------------------------------
// Priority: firecrawl → tavily → exa → brave → bing → ddg.
// Brave sits ahead of Bing because it runs an independent index and has a
// usable free tier; Bing's hosted API was sunsetted for new users in 2025.
// DuckDuckGo is last: free and keyless, but it is an HTML scrape and therefore
// the least reliable of the set.

const API_PROVIDERS: SearchProvider[] = [
  firecrawlProvider,
  tavilyProvider,
  exaProvider,
  braveProvider,
  bingProvider,
]

const ALL_PROVIDERS: SearchProvider[] = [...API_PROVIDERS, duckduckgoProvider]

const PROVIDER_BY_NAME: Record<string, SearchProvider> = {
  firecrawl: firecrawlProvider,
  tavily: tavilyProvider,
  exa: exaProvider,
  brave: braveProvider,
  bing: bingProvider,
  ddg: duckduckgoProvider,
}

export type ProviderMode = 'auto' | keyof typeof PROVIDER_BY_NAME

export function getAvailableProviders(): SearchProvider[] {
  return ALL_PROVIDERS.filter(p => p.isConfigured())
}

/** Providers that need a key and have one configured. */
export function getConfiguredApiProviders(): SearchProvider[] {
  return API_PROVIDERS.filter(p => p.isConfigured())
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
 * - Auto → every configured provider, DuckDuckGo last
 * - Explicit → the selected provider (when configured), DuckDuckGo last
 */
export function getProviderChain(mode: ProviderMode): SearchProvider[] {
  if (mode === 'auto') {
    return getAvailableProviders()
  }

  const selected = PROVIDER_BY_NAME[mode]
  if (!selected) return [duckduckgoProvider]
  if (selected === duckduckgoProvider) return [duckduckgoProvider]
  return selected.isConfigured()
    ? [selected, duckduckgoProvider]
    : [duckduckgoProvider]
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

  // Explicit mode with no key: the chain is DuckDuckGo alone, but the user
  // should still be told why their selection was not used.
  if (mode !== 'auto') {
    const selected = PROVIDER_BY_NAME[mode]
    if (selected && selected !== duckduckgoProvider && !selected.isConfigured()) {
      preNotice = `${selected.name} is not configured (set its API key in /web-tools). Using DuckDuckGo.`
    }
  }

  for (const provider of chain) {
    try {
      const output = await withWebSearchTimeout(
        combinedSignal => provider.search(input, combinedSignal),
        signal,
        { providerName: provider.name },
      )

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
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))

      // Cancellation must stop immediately — don't fall through to other providers
      if (error.name === 'AbortError' || signal?.aborted) {
        throw error
      }

      failures.push({ provider: provider.name, error })
      console.error(`[web-search] ${provider.name} failed: ${error.message}`)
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
