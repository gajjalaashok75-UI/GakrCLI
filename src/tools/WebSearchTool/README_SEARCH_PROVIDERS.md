# Web Providers

GakrCLI's web tools work with **no configuration**: DuckDuckGo and Bing's
public result page need no API key and run in parallel as the keyless fallback.
Configure one or more providers in `/web-tools` to use keyed APIs instead.

`/web-tools` has Search, Fetch, Images, and Videos tabs. It only configures
providers; it does not select a default provider or set a priority order. A
provider configured once is reused by every tool it supports (for example,
Firecrawl serves search, fetch, and image search).

When a tool runs, it checks all configured providers for that tool, picks one at
random, and uses it. If that provider fails, it tries the other configured
providers, then falls back to the keyless backends. When no provider is
configured, the keyless backends run in parallel.

Search backends are independent of the model provider. Anthropic, Codex/OpenAI
shims, NVIDIA NIM and every other model backend use the same selection logic.

## Supported Providers

| Provider | Configuration | Auth | Fetch | Images | Videos |
|---|---|---|---|---|---|
| Firecrawl | `/web-tools` → Firecrawl, or `FIRECRAWL_API_KEY` / `FIRECRAWL_API_URL` | `Authorization: Bearer` | yes | yes | — |
| Tavily | `/web-tools` → Tavily, or `TAVILY_API_KEY` | `Authorization: Bearer` | yes | yes | — |
| Exa | `/web-tools` → Exa, or `EXA_API_KEY` | `x-api-key` | yes | — | — |
| You.com | `/web-tools` → You.com, or `YOU_API_KEY` | `X-API-Key` | — | — | — |
| Jina | `/web-tools` → Jina, or `JINA_API_KEY` | `Authorization: Bearer` | yes | — | — |
| Brave | `/web-tools` → Brave, or `BRAVE_API_KEY` | `X-Subscription-Token` | — | yes | yes |
| Bing | `/web-tools` → Bing, or `BING_API_KEY` | `Ocp-Apim-Subscription-Key` | — | yes | yes |
| Mojeek | `/web-tools` → Mojeek, or `MOJEEK_API_KEY` | `api_key` query parameter | — | — | — |
| Linkup | `/web-tools` → Linkup, or `LINKUP_API_KEY` | `Authorization: Bearer` | yes | — | — |
| Custom | `/web-tools` → Custom, or `WEB_SEARCH_API` / `WEB_PROVIDER` | configurable | — | — | — |

Keyless backends (DuckDuckGo, Bing HTML, Openverse, YouTube, and direct HTTP
fetch) are not shown in `/web-tools` because they need no configuration.

Values configured in `/web-tools` are stored in the user settings file and take
precedence over the matching environment variable.

Every keyed provider is optional. A provider with no key is skipped, never an
error, so the panel and the env vars can hold any subset of keys.

Base URLs can be set in `/web-tools` or with `EXA_API_BASE_URL`,
`YOU_API_BASE_URL`, `JINA_API_BASE_URL`, `JINA_READER_BASE_URL`,
`MOJEEK_API_BASE_URL`, `LINKUP_API_BASE_URL`, `BRAVE_API_BASE_URL`,
`BING_API_BASE_URL`, `TAVILY_API_URL`, and `FIRECRAWL_API_URL`. The hosted APIs
are the defaults.

### Jina response mode

Jina reads every result page by default, which costs one credit per result and
adds latency. GakrCLI sends `X-Respond-With: no-content`, so Jina returns
titles, URLs and descriptions only — one credit per search.

```bash
JINA_RESPOND_WITH=markdown   # or text | html | screenshot
JINA_RESPOND_WITH=off        # send no X-Respond-With header (Jina's default)
```

`no-content` is the default when the variable is unset. Jina's search API caps a
single call at 20 results; Mojeek caps it at 10, and both are clamped
automatically.

### Mojeek errors

Mojeek answers `HTTP 200` with `response.status` set to an error string when the
key is rejected or the daily allowance is exhausted. The provider checks that
field and raises the error, so an exhausted allowance falls through to the next
provider instead of looking like an empty result set.

## Selection and fallback

`/web-tools` only stores provider configuration. It has no default-provider
selector and no priority order.

When a tool runs, it checks the configured providers for that tool and picks one
at random. If that provider fails — rate limit, quota or billing problem,
invalid API key, timeout — the remaining configured providers are tried, then
the keyless backends. If no provider is configured, the keyless backends run in
parallel.

`WEB_SEARCH_PROVIDER` is an optional environment override for debugging or
scripting. It is not set by `/web-tools`.

| Mode | Behavior |
|---|---|
| `auto` (default) | One configured provider at random, then the rest, then keyless |
| `firecrawl` / `tavily` / `exa` / `you` / `jina` / `brave` / `bing` / `mojeek` / `linkup` | That provider, then DuckDuckGo, then Bing (keyless) |
| `custom` | Your own endpoint, then DuckDuckGo, then Bing (keyless) |
| `ddg` | DuckDuckGo only |
| `bing-html` | Bing's result page only |

If the final result came from a fallback, the tool result starts with a notice
naming the provider that failed and the one that answered, e.g.

```
tavily hit its limit or has a billing problem: Tavily search error 429: ...
Fell back to duckduckgo.
```

## Keyless backends

The keyless backends scrape server-rendered pages over plain `GET` with a
browser-like header set (rotating Chromium profile, client hints, `Sec-Fetch-*`).
They detect block pages and block statuses (202/403/429) and report them as a
rate limit instead of returning an empty list.

Web search queries DuckDuckGo and Bing **in parallel**, in a single round-trip,
and merges the answers (ranked, de-duplicated, cached for five minutes). When
one backend is blocked the other still answers, and the result names the backend
that answered (`Provider: bing-html`) plus a notice explaining what failed. When
both fail, the error reports both failures — DuckDuckGo's block page is never
allowed to turn into a silent empty result set. Selecting `ddg` or `bing-html`
explicitly still queries only that backend.

| Backend | Endpoints |
|---|---|
| DuckDuckGo | `html.duckduckgo.com/html/`, then `lite.duckduckgo.com/lite/`; `duckduckgo.com/i.js` and `v.js` (with a `vqd` token) for images and videos |
| Bing | `bing.com/search`, `bing.com/images/search`, `bing.com/videos/search` |
| Openverse | `api.openverse.org/v1/images/` (Creative Commons images) |
| YouTube | `youtube.com/results` (`ytInitialData`) |

The earlier `duck-duck-scrape` integration used a `POST` request, which
DuckDuckGo answers with its "anomaly in the request" block page on most
networks, surfacing as a bogus rate-limit error. That library is no longer used.

## Custom search endpoint

`/web-tools` → Custom points the search tool at any JSON search API. Two presets
fill in the request shape:

| Preset | Endpoint | Auth |
|---|---|---|
| `searxng` | your instance's `/search` (required) | none by default |
| `serpapi` | `https://serpapi.com/search.json` | `api_key` query parameter |

Without a preset, the endpoint is fully described by configuration:

| Field | Env fallback | Meaning |
|---|---|---|
| Endpoint URL | `WEB_SEARCH_API` / `WEB_URL_TEMPLATE` | `{query}` puts the query in the path |
| Method | `WEB_METHOD` | `GET` (default) or `POST` |
| Query param | `WEB_QUERY_PARAM` | parameter name, default `q` |
| Results path | `WEB_JSON_PATH` | dotted path to the result array |
| Extra params | `WEB_PARAMS` | JSON object of static query parameters |
| Headers | `WEB_HEADERS` | `Name: value; Name2: value2` |
| POST body | `WEB_BODY_TEMPLATE` | `{query}` is substituted; JSON templates get a JSON-escaped query |
| API key | `WEB_KEY` | sent in a header or as a query parameter |
| Auth header | `WEB_AUTH_HEADER` | header to use; `""` sends no auth header |
| Auth scheme | `WEB_AUTH_SCHEME` | prefix, default `Bearer`; `""` sends the bare token |
| Timeout | `WEB_CUSTOM_TIMEOUT_SEC` | per-attempt timeout, default 30s |

Responses are read with the preset adapter when there is one, else the configured
`WEB_JSON_PATH`, else the usual shapes (`results`, `items`, `data`,
`organic_results`, …). Nodes with neither a title nor a URL are dropped.

Because this is a generic outbound HTTP client, the risky knobs are constrained:

- `https://` only, unless `WEB_CUSTOM_ALLOW_HTTP=true` (which allows `http://`
  but never another scheme)
- private, loopback, link-local, CGNAT, multicast and reserved addresses
  blocked — IPv4, IPv6, IPv4-mapped IPv6, and trailing-dot spellings such as
  `localhost.` — unless `WEB_CUSTOM_ALLOW_PRIVATE=true`, needed for a SearXNG
  instance on localhost
- the hostname is resolved once and rejected when any answer is a private
  address, so `internal.example` → `10.0.0.5` does not work; the socket is then
  pinned to that validated address, so a DNS answer that changes afterwards
  cannot redirect the connection inward. TLS still verifies the certificate
  against the hostname and still sends it as SNI, so pinning never weakens
  certificate checks or trusts an IP
- redirects are followed manually (at most 5) and every hop gets the same
  protocol, address and DNS checks; credential headers are dropped as soon as
  the origin changes, and a redirect never turns a POST into a credentialed GET
  to another host
- header names restricted to an allowlist (`Authorization`, `X-Api-Key`,
  `X-Subscription-Token`, `Content-Type`, …) unless
  `WEB_CUSTOM_ALLOW_ARBITRARY_HEADERS=true`; names must be valid HTTP tokens
  and values reject CR/LF
- POST bodies capped at 300 KB (`WEB_CUSTOM_MAX_BODY_KB`); responses are read
  with a 5 MB cap
- per-attempt timeout clamped to 1–300 s (`WEB_CUSTOM_TIMEOUT_SEC`), one retry
  on a 5xx or network error, never on a 4xx or a bad payload; caller
  cancellation wins
- the API key is redacted from upstream error text before it reaches the model
- a one-time warning naming the endpoint when custom search is first used

One limit remains: a hostname that only the local resolver knows can still
point inward if `WEB_CUSTOM_ALLOW_PRIVATE=true` was set for another reason. That
opt-in is explicit, so it is treated as an operator decision rather than a bug.

## Image and video search

`ImageSearch` and `VideoSearch` use the same rule as web search: pick one
configured provider at random, try the rest on failure, and use the keyless
backends in parallel only when no provider is configured (or all configured
providers fail).

| Tool | Configured providers | Keyless fallback (parallel) |
|---|---|---|
| `ImageSearch` | Firecrawl, Tavily, Brave, Bing | DuckDuckGo, Bing, Openverse |
| `VideoSearch` | Brave, Bing | DuckDuckGo, Bing, YouTube |

Exa has no image or video endpoint, so it only serves web search and fetch.
Tavily's image results are bare image URLs with no page URL, so those hits are
keyed by the image itself and carry no size.

Hits are de-duplicated by URL/image URL, ranked, and the duration filter is
applied to every backend's hits. Each hit names the backend that returned it.
Backend failures are reported in the result (`Provider errors: …`). Results are
cached for five minutes.

## Web Fetch

`/web-tools` → Fetch configures `WebFetchTool`. It picks one configured fetch
provider at random, tries the rest on failure, then falls back to direct HTTP.

| Provider | Endpoint |
|---|---|
| Firecrawl | `POST /v2/scrape` |
| Tavily | `POST /extract` |
| Exa | `POST /contents` |
| Jina | `GET r.jina.ai/<url>` |
| Linkup | `POST /v1/fetch` |
| Direct HTTP (keyless) | Fetches the URL directly (timeout default 60s) |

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
export YOU_API_KEY=...
export JINA_API_KEY=...
export MOJEEK_API_KEY=...
export LINKUP_API_KEY=...

# Optional overrides
export WEB_SEARCH_PROVIDER=auto          # auto | firecrawl | tavily | exa | you | jina | brave | bing | mojeek | linkup | custom | ddg | bing-html
export WEB_SEARCH_TIMEOUT_SEC=15         # per-provider timeout (default 15s)
export JINA_RESPOND_WITH=no-content      # no-content | markdown | text | html | screenshot | off
```

```bash
# Custom search endpoint (all optional; /web-tools → Custom wins)
export WEB_PROVIDER=searxng               # searxng | serpapi | (unset for generic)
export WEB_SEARCH_API=https://searx.example.com/search
export WEB_METHOD=GET
export WEB_QUERY_PARAM=q
export WEB_JSON_PATH=results
export WEB_PARAMS='{"language":"en"}'
export WEB_HEADERS='X-Api-Version: 2'
export WEB_KEY=...
export WEB_AUTH_HEADER=Authorization      # "" disables the auth header
export WEB_AUTH_SCHEME=Bearer             # "" sends the bare token
export WEB_CUSTOM_TIMEOUT_SEC=30
export WEB_CUSTOM_ALLOW_HTTP=false        # opt-in: allow plain http endpoints
export WEB_CUSTOM_ALLOW_PRIVATE=false     # opt-in: allow localhost / private IPs
export WEB_CUSTOM_ALLOW_ARBITRARY_HEADERS=false
export WEB_CUSTOM_MAX_BODY_KB=300
```

Provider base URLs and the custom endpoint are configured in `/web-tools`.

## Adding a provider

1. Add `src/tools/WebSearchTool/providers/<name>.ts` implementing
   `SearchProvider` (`types.ts`).
2. Register it in `API_PROVIDERS` and `PROVIDER_BY_NAME` in
   `providers/index.ts`.
3. Add its key and base URL getters to `src/tools/webToolsConfig.ts`.
4. Add its entry and fields to `src/tools/webToolsProviders.ts`.
5. If it supports fetch, add it to `src/tools/WebFetchTool/providers.ts`.

Providers must apply `applyDomainFilters` and honor `getMaxResults(input)`.
