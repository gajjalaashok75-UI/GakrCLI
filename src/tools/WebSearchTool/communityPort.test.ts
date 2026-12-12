import { afterEach, describe, expect, test } from 'bun:test'
import {
  runCommunityImageSearch,
  runCommunityTextSearch,
  runCommunityVideoSearch,
} from './communityPort.js'

const originalFetch = globalThis.fetch

type Route = {
  match: (url: string) => boolean
  status?: number
  body: string
}

let calls: string[] = []

function installFetch(routes: Route[]): void {
  calls = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input.toString()
    calls.push(url)

    const route = routes.find(candidate => candidate.match(url))
    if (!route) {
      return new Response('not found', { status: 404 })
    }
    return new Response(route.body, { status: route.status ?? 200 })
  }) as unknown as typeof fetch
}

function has(url: string, fragment: string): boolean {
  return url.includes(fragment)
}

function bingWrappedHref(target: string): string {
  const encoded = Buffer.from(target).toString('base64url')
  return `https://www.bing.com/ck/a?!&amp;&amp;p=abc&amp;u=a1${encoded}&amp;ntb=1`
}

const BING_WEB_HTML = `
<ol id="b_results">
  <li class="b_algo">
    <h2><a href="${bingWrappedHref('https://example.org/bing-wrapped')}">Bing Wrapped Result</a></h2>
    <div class="b_caption"><p class="b_lineclamp2">A bing snippet.<a class="b_algoReadMore" href="#">Read more</a></p></div>
  </li>
  <li class="b_algo">
    <h2><a href="https://example.net/plain">Bing Plain Result</a></h2>
    <div class="b_caption"><p class="b_lineclamp2">Another snippet.</p></div>
  </li>
</ol>`

const BING_IMAGE_HTML = `
<a class="iusc" m="{&quot;murl&quot;:&quot;https://img.example/one.jpg&quot;,&quot;turl&quot;:&quot;https://thumb.example/one.jpg&quot;,&quot;purl&quot;:&quot;https://page.example/one&quot;,&quot;t&quot;:&quot;Image One&quot;,&quot;desc&quot;:&quot;First image&quot;}"></a>
<a class="iusc" m="{&quot;murl&quot;:&quot;https://img.example/two.jpg&quot;,&quot;turl&quot;:&quot;https://thumb.example/two.jpg&quot;,&quot;purl&quot;:&quot;https://page.example/two&quot;,&quot;t&quot;:&quot;Image Two&quot;}"></a>`

const BING_VIDEO_HTML = `
<div class="mc_vtvc_meta_row"><span class="mc_vtvc_meta_row_channel">Channel B</span></div>
<div class="vrhdata" vrhm="{&quot;murl&quot;:&quot;https://www.youtube.com/watch?v=bbb&quot;,&quot;vt&quot;:&quot;Video B&quot;,&quot;du&quot;:&quot;00:45&quot;,&quot;thid&quot;:&quot;THUMB&quot;}"></div>`

const OPENVERSE_JSON = JSON.stringify({
  results: [
    {
      url: 'https://images.example/openverse.jpg',
      thumbnail: 'https://images.example/openverse-thumb.jpg',
      foreign_landing_url: 'https://gallery.example/openverse',
      title: 'Openverse Image',
      width: 1024,
      height: 768,
      source: 'flickr',
      creator: 'A Photographer',
    },
  ],
})

function youtubeHtml(videos: Array<{ id: string; title: string; length: string }>): string {
  const ytInitialData = {
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: {
          sectionListRenderer: {
            contents: [
              {
                itemSectionRenderer: {
                  contents: videos.map(video => ({
                    videoRenderer: {
                      videoId: video.id,
                      title: { runs: [{ text: video.title }] },
                      lengthText: { simpleText: video.length },
                      ownerText: { runs: [{ text: 'Channel A' }] },
                      thumbnail: {
                        thumbnails: [
                          { url: `https://i.ytimg.com/vi/${video.id}/hq.jpg` },
                        ],
                      },
                    },
                  })),
                },
              },
            ],
          },
        },
      },
    },
  }
  return `<html><script>var ytInitialData = ${JSON.stringify(ytInitialData)};</script></html>`
}

afterEach(() => {
  globalThis.fetch = originalFetch
  calls = []
})

describe('community text search', () => {
  test('falls back to Bing when DuckDuckGo serves its rate-limit page', async () => {
    installFetch([
      {
        match: url => has(url, 'duckduckgo.com'),
        status: 202,
        body: 'anomaly in the request',
      },
      { match: url => has(url, 'bing.com/search'), body: BING_WEB_HTML },
    ])

    const result = await runCommunityTextSearch({
      query: 'fallback to bing text',
      max_results: 5,
    })

    expect(result.hits).toHaveLength(2)
    expect(result.hits[0]).toMatchObject({
      title: 'Bing Wrapped Result',
      url: 'https://example.org/bing-wrapped',
      provider: 'bing-html',
    })
    expect(result.hits[0]?.snippet).toBe('A bing snippet.')
    expect(result.hits[1]?.url).toBe('https://example.net/plain')
    expect(result.providers).toEqual(['duckduckgo', 'bing-html'])
    expect(result.error).toContain('duckduckgo')
  })

  test('parses DuckDuckGo HTML results when it is not blocked', async () => {
    installFetch([
      {
        match: url => has(url, 'html.duckduckgo.com'),
        body: `
          <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fopenai.com%2F&amp;rut=abc">
            OpenAI | Research &amp; Deployment
          </a>
          <a class="result__snippet">Creating safe and beneficial AI systems.</a>`,
      },
      { match: url => has(url, 'bing.com/search'), body: '<ol></ol>' },
    ])

    const result = await runCommunityTextSearch({
      query: 'openai official website',
      max_results: 2,
    })

    expect(result.error).toBeUndefined()
    expect(result.hits).toHaveLength(1)
    expect(result.hits[0]).toMatchObject({
      title: 'OpenAI | Research & Deployment',
      url: 'https://openai.com/',
      snippet: 'Creating safe and beneficial AI systems.',
      provider: 'duckduckgo',
    })
  })

  test('reports every provider failure instead of returning a silent empty set', async () => {
    installFetch([
      { match: url => has(url, 'duckduckgo.com'), status: 202, body: 'anomaly' },
      { match: url => has(url, 'bing.com'), status: 429, body: 'slow down' },
    ])

    const result = await runCommunityTextSearch({
      query: 'everything blocked',
      max_results: 3,
    })

    expect(result.hits).toEqual([])
    expect(result.error).toContain('duckduckgo')
    expect(result.error).toContain('bing-html')
  })
})

describe('community image search', () => {
  test('merges DuckDuckGo, Bing and Openverse results in parallel', async () => {
    installFetch([
      {
        match: url => has(url, 'duckduckgo.com/?q='),
        body: `<html><script>vqd="4-1234567890"</script></html>`,
      },
      {
        match: url => has(url, 'duckduckgo.com/i.js'),
        body: JSON.stringify({
          results: [
            {
              title: 'DuckDuckGo Image',
              url: 'https://ddg.example/page',
              image: 'https://ddg.example/image.jpg',
              thumbnail: 'https://ddg.example/thumb.jpg',
              width: 800,
              height: 600,
              source: 'ddg.example',
            },
          ],
        }),
      },
      { match: url => has(url, 'bing.com/images/search'), body: BING_IMAGE_HTML },
      { match: url => has(url, 'api.openverse.org'), body: OPENVERSE_JSON },
    ])

    const result = await runCommunityImageSearch({
      query: 'merged image query',
      max_results: 4,
    })

    expect(result.providers).toEqual(['duckduckgo', 'bing-html', 'openverse'])
    expect(result.error).toBeUndefined()

    const byProvider = Object.fromEntries(
      result.hits.map(hit => [hit.provider, hit]),
    )
    expect(byProvider.duckduckgo).toMatchObject({
      title: 'DuckDuckGo Image',
      url: 'https://ddg.example/page',
      image_url: 'https://ddg.example/image.jpg',
      thumbnail_url: 'https://ddg.example/thumb.jpg',
      width: 800,
      height: 600,
    })
    expect(byProvider['bing-html']).toBeDefined()
    expect(
      result.hits.find(hit => hit.provider === 'bing-html' && hit.title === 'Image One'),
    ).toMatchObject({
      title: 'Image One',
      url: 'https://page.example/one',
      image_url: 'https://img.example/one.jpg',
      thumbnail_url: 'https://thumb.example/one.jpg',
    })
    expect(byProvider.openverse).toMatchObject({
      title: 'Openverse Image',
      url: 'https://gallery.example/openverse',
      image_url: 'https://images.example/openverse.jpg',
      width: 1024,
      height: 768,
      snippet: 'By A Photographer',
    })
  })

  test('still returns images when DuckDuckGo is blocked', async () => {
    installFetch([
      { match: url => has(url, 'duckduckgo.com'), status: 202, body: 'anomaly' },
      { match: url => has(url, 'bing.com/images/search'), body: BING_IMAGE_HTML },
      { match: url => has(url, 'api.openverse.org'), body: OPENVERSE_JSON },
    ])

    const result = await runCommunityImageSearch({
      query: 'blocked duckduckgo images',
      max_results: 3,
    })

    expect(result.hits.length).toBeGreaterThan(0)
    expect(result.hits.every(hit => hit.provider !== 'duckduckgo')).toBe(true)
    expect(result.error).toContain('duckduckgo')
  })

  test('applies domain filters to merged hits', async () => {
    installFetch([
      { match: url => has(url, 'duckduckgo.com'), status: 202, body: 'anomaly' },
      { match: url => has(url, 'bing.com/images/search'), body: BING_IMAGE_HTML },
      { match: url => has(url, 'api.openverse.org'), body: OPENVERSE_JSON },
    ])

    const result = await runCommunityImageSearch({
      query: 'filtered image query',
      max_results: 5,
      allowed_domains: ['page.example'],
    })

    expect(result.hits.length).toBeGreaterThan(0)
    expect(result.hits.every(hit => new URL(hit.url).hostname === 'page.example')).toBe(
      true,
    )
  })
})

describe('community video search', () => {
  test('merges YouTube and Bing videos and keeps metadata', async () => {
    installFetch([
      { match: url => has(url, 'duckduckgo.com'), status: 202, body: 'anomaly' },
      {
        match: url => has(url, 'youtube.com/results'),
        body: youtubeHtml([
          { id: 'abc123', title: 'YouTube Video', length: '25:00' },
        ]),
      },
      { match: url => has(url, 'bing.com/videos/search'), body: BING_VIDEO_HTML },
    ])

    const result = await runCommunityVideoSearch({
      query: 'merged video query',
      max_results: 4,
    })

    expect(result.providers).toEqual(['duckduckgo', 'bing-html', 'youtube'])

    const byProvider = Object.fromEntries(
      result.hits.map(hit => [hit.provider, hit]),
    )
    expect(byProvider.youtube).toMatchObject({
      title: 'YouTube Video',
      url: 'https://www.youtube.com/watch?v=abc123',
      duration: '25:00',
      publisher: 'Channel A',
      published_on: 'YouTube',
      embed_url: 'https://www.youtube.com/embed/abc123',
    })
    expect(byProvider['bing-html']).toMatchObject({
      title: 'Video B',
      url: 'https://www.youtube.com/watch?v=bbb',
      duration: '0:45',
      publisher: 'Channel B',
      published_on: 'YouTube',
    })
  })

  test('filters every provider by the requested duration bucket', async () => {
    installFetch([
      { match: url => has(url, 'duckduckgo.com'), status: 202, body: 'anomaly' },
      {
        match: url => has(url, 'youtube.com/results'),
        body: youtubeHtml([
          { id: 'short1', title: 'Short Clip', length: '2:30' },
          { id: 'long1', title: 'Long Documentary', length: '48:00' },
        ]),
      },
      { match: url => has(url, 'bing.com/videos/search'), body: BING_VIDEO_HTML },
    ])

    const result = await runCommunityVideoSearch({
      query: 'duration filtered query',
      max_results: 5,
      duration: 'long',
    })

    expect(result.hits.map(hit => hit.title)).toEqual(['Long Documentary'])
  })
})
