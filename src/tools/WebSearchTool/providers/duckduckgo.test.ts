import { afterEach, describe, expect, test } from 'bun:test'
import {
  duckduckgoProvider,
  isDuckDuckGoBlocked,
  parseDuckDuckGoHtml,
  parseDuckDuckGoLite,
  resolveDuckDuckGoUrl,
} from './duckduckgo.js'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

const HTML_FIXTURE = `
<div class="result results_links results_links_deep web-result">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fopenai.com%2Fapi%2F&amp;rut=abc">API Platform | OpenAI</a>
  </h2>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fopenai.com%2Fapi%2F">Our <b>API</b> platform offers the latest models &amp; guides.</a>
</div>
<div class="result results_links results_links_deep web-result">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fplatform.openai.com%2Fdocs&amp;rut=def">OpenAI Docs</a>
  </h2>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fplatform.openai.com%2Fdocs">Documentation for the platform.</a>
</div>
`

const LITE_FIXTURE = `
<table>
  <tr>
    <td valign="top">1.&nbsp;</td>
    <td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=1" class='result-link'>Example A</a></td>
  </tr>
  <tr>
    <td>&nbsp;&nbsp;&nbsp;</td>
    <td class='result-snippet'>First &amp; best snippet.</td>
  </tr>
  <tr>
    <td valign="top">2.&nbsp;</td>
    <td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fb&amp;rut=2" class='result-link'>Example B</a></td>
  </tr>
</table>
`

describe('resolveDuckDuckGoUrl', () => {
  test('decodes the uddg redirect target', () => {
    expect(
      resolveDuckDuckGoUrl(
        '//duckduckgo.com/l/?uddg=https%3A%2F%2Fopenai.com%2Fapi%2F&amp;rut=x',
      ),
    ).toBe('https://openai.com/api/')
  })

  test('keeps direct external URLs', () => {
    expect(resolveDuckDuckGoUrl('https://example.com/page')).toBe(
      'https://example.com/page',
    )
  })

  test('resolves protocol-relative external URLs', () => {
    expect(resolveDuckDuckGoUrl('//example.com/page')).toBe('https://example.com/page')
  })

  test('drops DuckDuckGo-internal links without a target', () => {
    expect(resolveDuckDuckGoUrl('/settings')).toBeUndefined()
    expect(resolveDuckDuckGoUrl('//duckduckgo.com/y.js?ad=1')).toBeUndefined()
  })

  test('drops non-http targets', () => {
    expect(resolveDuckDuckGoUrl('javascript:alert(1)')).toBeUndefined()
  })
})

describe('parseDuckDuckGoHtml', () => {
  test('extracts title, decoded URL and snippet', () => {
    const hits = parseDuckDuckGoHtml(HTML_FIXTURE)

    expect(hits).toHaveLength(2)
    expect(hits[0]).toEqual({
      title: 'API Platform | OpenAI',
      url: 'https://openai.com/api/',
      description: 'Our API platform offers the latest models & guides.',
    })
    expect(hits[1].url).toBe('https://platform.openai.com/docs')
  })

  test('respects the requested limit', () => {
    expect(parseDuckDuckGoHtml(HTML_FIXTURE, 1)).toHaveLength(1)
  })

  test('deduplicates repeated URLs', () => {
    const duplicated = `${HTML_FIXTURE}${HTML_FIXTURE}`
    expect(parseDuckDuckGoHtml(duplicated)).toHaveLength(2)
  })

  test('returns no hits for a page without results', () => {
    expect(parseDuckDuckGoHtml('<html><body>No results.</body></html>')).toEqual([])
  })
})

describe('parseDuckDuckGoLite', () => {
  test('extracts results from the lite table layout', () => {
    const hits = parseDuckDuckGoLite(LITE_FIXTURE)

    expect(hits).toHaveLength(2)
    expect(hits[0]).toEqual({
      title: 'Example A',
      url: 'https://example.com/a',
      description: 'First & best snippet.',
    })
    expect(hits[1].url).toBe('https://example.com/b')
  })
})

describe('isDuckDuckGoBlocked', () => {
  test('flags anomaly pages and limit statuses', () => {
    expect(isDuckDuckGoBlocked(202, '')).toBe(true)
    expect(isDuckDuckGoBlocked(429, '')).toBe(true)
    expect(
      isDuckDuckGoBlocked(200, '<div>There was an anomaly in the request</div>'),
    ).toBe(true)
  })

  test('does not flag a normal results page', () => {
    expect(isDuckDuckGoBlocked(200, HTML_FIXTURE)).toBe(false)
  })
})

describe('duckduckgoProvider', () => {
  test('is always configured because it needs no API key', () => {
    expect(duckduckgoProvider.isConfigured()).toBe(true)
  })

  test('aborts before starting network work', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(
      duckduckgoProvider.search({ query: 'test' }, controller.signal),
    ).rejects.toThrow(/aborted/i)
  })

  test('falls back to the lite endpoint when the html endpoint is blocked', async () => {
    const requested: string[] = []
    globalThis.fetch = (async (input: any) => {
      const url = String(input)
      requested.push(url)
      if (url.includes('html.duckduckgo.com')) {
        return new Response('anomaly in the request', { status: 202 })
      }
      return new Response(LITE_FIXTURE, { status: 200 })
    }) as typeof fetch

    const out = await duckduckgoProvider.search({ query: 'openai api' })

    expect(requested).toHaveLength(2)
    expect(out.providerName).toBe('duckduckgo')
    expect(out.hits.map(h => h.url)).toEqual([
      'https://example.com/a',
      'https://example.com/b',
    ])
  })

  test('reports why an empty page was returned when the other endpoint failed', async () => {
    globalThis.fetch = (async (input: any) => {
      const url = String(input)
      if (url.includes('html.duckduckgo.com')) {
        return new Response('anomaly in the request', { status: 202 })
      }
      return new Response('<html><body>No results.</body></html>', { status: 200 })
    }) as typeof fetch

    const out = await duckduckgoProvider.search({ query: 'nothing matches this' })

    expect(out.hits).toEqual([])
    expect(out.notice).toContain('DuckDuckGo returned no usable hits')
    expect(out.notice).toContain('rate-limiting')
  })

  test('adds no notice when both endpoints answer with an empty page', async () => {
    globalThis.fetch = (async () =>
      new Response('<html><body>No results.</body></html>', { status: 200 })) as unknown as typeof fetch

    const out = await duckduckgoProvider.search({ query: 'nothing matches this' })

    expect(out.hits).toEqual([])
    expect(out.notice).toBeUndefined()
  })

  test('applies domain filters to scraped hits', async () => {
    globalThis.fetch = (async () =>
      new Response(HTML_FIXTURE, { status: 200 })) as unknown as typeof fetch

    const out = await duckduckgoProvider.search({
      query: 'q',
      blocked_domains: ['openai.com'],
    })

    expect(out.hits).toEqual([])
  })
})
