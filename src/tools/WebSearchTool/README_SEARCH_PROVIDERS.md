# Web Search Providers

GakrCLI's web search tool works with **no configuration**: DuckDuckGo needs no
API key and is always available. Configure one of the other providers to get
better results, either in the `/web-tools` panel or with an environment
variable.

Search backends are independent of the model provider. Anthropic, Codex/OpenAI
shims, NVIDIA NIM and every other model backend run the same provider chain.

## Supported Providers

| Provider | Configuration | Auth |
|---|---|---|
| Firecrawl | `/web-tools` → Firecrawl, or `FIRECRAWL_API_KEY` / `FIRECRAWL_API_URL` | `Authorization: Bearer` |
| Tavily | `/web-tools` → Tavily, or `TAVILY_API_KEY` | `Authorization: Bearer` |
| Exa | `/web-tools` → Exa, or `EXA_API_KEY` | `x-api-key` |
| Brave | `/web-tools` → Brave, or `BRAVE_API_KEY` | `X-Subscription-Token` |
| Bing | `/web-tools` → Bing, or `BING_API_KEY` | `Ocp-Apim-Subscription-Key` |
| DuckDuckGo | none — keyless fallback | — |

Values configured in `/web-tools` are stored in the user settings file and take
precedence over the matching environment variable.

## Selection and fallback

`/web-tools` → Search selects the backend. `WEB_SEARCH_PROVIDER` overrides it.

| Mode | Behavior |
|---|---|
| `auto` (default) | Every configured provider in priority order, DuckDuckGo last |
| `firecrawl` / `tavily` / `exa` / `brave` / `bing` | That provider, then DuckDuckGo |
| `ddg` | DuckDuckGo only |

Auto-mode priority:

```
firecrawl → tavily → exa → brave → bing → duckduckgo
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
the user to set its key in `/web-tools`; DuckDuckGo answers the search.

## DuckDuckGo fallback

DuckDuckGo is scraped over plain `GET` from its server-rendered endpoints:

```
https://html.duckduckgo.com/html/?q=...
https://lite.duckduckgo.com/lite/?q=...   (tried when the first is blocked)
```

The earlier `duck-duck-scrape` integration used a `POST` request, which
DuckDuckGo answers with its "anomaly in the request" block page on most
networks, surfacing as a bogus rate-limit error. The current implementation
detects the block page and regular block statuses (202/403/429) and retries the
lite endpoint instead.

## Web Fetch

`/web-tools` → Fetch configures `WebFetchTool`:

| Backend | Behavior |
|---|---|
| Tavily Extract (default) | Uses Tavily `/extract` when a Tavily key is configured, then Firecrawl if configured, then direct HTTP |
| HTTP Direct | Fetches the URL directly (timeout from `/web-tools`, default 60s) |

## Environment variables

```bash
# Provider keys (all optional)
export FIRECRAWL_API_KEY=fc-...
export TAVILY_API_KEY=tvly-...
export EXA_API_KEY=...
export BRAVE_API_KEY=...
export BING_API_KEY=...

# Optional overrides
export WEB_SEARCH_PROVIDER=auto          # auto | firecrawl | tavily | exa | brave | bing | ddg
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
