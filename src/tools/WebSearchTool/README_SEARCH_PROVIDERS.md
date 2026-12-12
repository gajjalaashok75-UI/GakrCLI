# Web Search Providers

GakrCLI's web search tool works with **no configuration**: DuckDuckGo and Bing's
public result page need no API key and are always available. Configure one of the
other providers to get better results, either in the `/web-tools` panel or with an
environment variable.

Search backends are independent of the model provider. Anthropic, Codex/OpenAI
shims, NVIDIA NIM and every other model backend run the same provider chain.

## Supported Providers

| Provider | Configuration | Auth | Images | Videos |
|---|---|---|---|---|
| Firecrawl | `/web-tools` → Firecrawl, or `FIRECRAWL_API_KEY` / `FIRECRAWL_API_URL` | `Authorization: Bearer` | yes | — |
| Tavily | `/web-tools` → Tavily, or `TAVILY_API_KEY` | `Authorization: Bearer` | yes | — |
| Exa | `/web-tools` → Exa, or `EXA_API_KEY` | `x-api-key` | — | — |
| Brave | `/web-tools` → Brave, or `BRAVE_API_KEY` | `X-Subscription-Token` | yes | yes |
| Bing | `/web-tools` → Bing, or `BING_API_KEY` | `Ocp-Apim-Subscription-Key` | yes | yes |
| DuckDuckGo | none — keyless | — | yes | yes |
| Bing (keyless) | none — keyless | — | yes | yes |

Values configured in `/web-tools` are stored in the user settings file and take
precedence over the matching environment variable.

`BRAVE_API_BASE_URL` and `BING_API_BASE_URL` point the Brave and Bing providers
at a gateway or proxy; the hosted APIs are the defaults.

## Selection and fallback

`/web-tools` → Search selects the backend. `WEB_SEARCH_PROVIDER` overrides it.

| Mode | Behavior |
|---|---|
| `auto` (default) | Every configured provider in priority order, then the keyless backends |
| `firecrawl` / `tavily` / `exa` / `brave` / `bing` | That provider, then DuckDuckGo, then Bing (keyless) |
| `ddg` | DuckDuckGo only |
| `bing-html` | Bing's result page only |

Auto-mode priority:

```
firecrawl → tavily → exa → brave → bing → duckduckgo → bing-html
```

Fallback is automatic. When a configured provider fails — rate limit, quota or
billing problem, invalid API key, timeout — the next provider in the chain is
tried. If the final result came from a fallback, the tool result starts with a
notice naming the provider that failed and the one that answered, e.g.

```
tavily hit its limit or has a billing problem: Tavily search error 429: ...
Fell back to duckduckgo.
```

A selected provider with no API key configured is skipped with a notice telling
the user to set its key in `/web-tools`; the keyless backends answer the search.

## Keyless backends

The keyless backends scrape server-rendered pages over plain `GET` with a
browser-like header set (rotating Chromium profile, client hints, `Sec-Fetch-*`).
They detect block pages and block statuses (202/403/429) and report them as a
rate limit instead of returning an empty list.

| Backend | Endpoints |
|---|---|
| DuckDuckGo | `html.duckduckgo.com/html/`, then `lite.duckduckgo.com/lite/`; `duckduckgo.com/i.js` and `v.js` (with a `vqd` token) for images and videos |
| Bing | `bing.com/search`, `bing.com/images/search`, `bing.com/videos/search` |
| Openverse | `api.openverse.org/v1/images/` (Creative Commons images) |
| YouTube | `youtube.com/results` (`ytInitialData`) |

The earlier `duck-duck-scrape` integration used a `POST` request, which
DuckDuckGo answers with its "anomaly in the request" block page on most
networks, surfacing as a bogus rate-limit error. That library is no longer used.

## Image and video search

`ImageSearch` and `VideoSearch` fan out to every backend for that kind at once
and merge the answers round-robin, so a blocked backend cannot empty the result
set. The keyed image/video APIs join the same fan-out as soon as their key is
configured — no separate setting, and no preference over the keyless backends.

| Tool | Backends queried in parallel |
|---|---|
| `ImageSearch` | DuckDuckGo, Bing, Openverse, plus Firecrawl, Tavily, Brave and Bing image APIs when configured |
| `VideoSearch` | DuckDuckGo, Bing, YouTube, plus the Brave and Bing video APIs when configured |

Exa has no image or video endpoint, so it only serves web search. Tavily's image
results are bare image URLs with no page URL, so those hits are keyed by the
image itself and carry no size.

Hits are de-duplicated by URL/image URL, ranked, and the duration filter is
applied to every backend's hits. Each hit names the backend that returned it.
Backend failures are reported in the result (`Provider errors: …`) without
discarding the hits the other backends returned. Results are cached for five
minutes.

## Web Fetch

`/web-tools` → Fetch configures `WebFetchTool`:

| Backend | Behavior |
|---|---|
| Tavily Extract (default) | Uses Tavily `/extract` when a Tavily key is configured, then Firecrawl if configured, then direct HTTP |
| HTTP Direct | Fetches the URL directly (timeout from `/web-tools`, default 60s) |

Direct HTTP converts the page to markdown and drops `<script>`, `<style>`,
`<noscript>`, `<template>`, `<svg>`, `<iframe>` and `<head>` payloads first, so
inline CSS and JavaScript do not crowd out the page content.

## Environment variables

```bash
# Provider keys (all optional)
export FIRECRAWL_API_KEY=fc-...
export TAVILY_API_KEY=tvly-...
export EXA_API_KEY=...
export BRAVE_API_KEY=...
export BING_API_KEY=...

# Optional overrides
export WEB_SEARCH_PROVIDER=auto          # auto | firecrawl | tavily | exa | brave | bing | ddg | bing-html
export WEB_SEARCH_TIMEOUT_SEC=15         # per-provider timeout (default 15s)
```

Provider endpoints (Tavily base URL, Firecrawl API URL) are configured in
`/web-tools`.

## Adding a provider

1. Add `src/tools/WebSearchTool/providers/<name>.ts` implementing
   `SearchProvider` (`types.ts`).
2. Register it in `ALL_PROVIDERS` / `PROVIDER_BY_NAME` and the `ProviderMode`
   union in `providers/index.ts`.
3. Add its key getter to `src/tools/webToolsConfig.ts`.
4. Add it to the `/web-tools` search list in
   `src/commands/web-tools/web-tools.tsx`.

Providers must apply `applyDomainFilters` and honor `getMaxResults(input)`.
