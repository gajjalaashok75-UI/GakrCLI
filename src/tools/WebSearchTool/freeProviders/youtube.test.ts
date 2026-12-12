import { describe, expect, test } from 'bun:test'
import { parseYouTubeResults } from './youtube.js'

function youtubeHtml(renderers: Array<Record<string, unknown>>): string {
  const ytInitialData = {
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: {
          sectionListRenderer: {
            contents: [
              {
                itemSectionRenderer: {
                  contents: renderers.map(videoRenderer => ({ videoRenderer })),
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

describe('parseYouTubeResults', () => {
  test('extracts video metadata from ytInitialData', () => {
    const html = youtubeHtml([
      {
        videoId: 'abc123',
        title: { runs: [{ text: 'Red Panda Documentary' }] },
        lengthText: { simpleText: '50:01' },
        viewCountText: { simpleText: '240,625 views' },
        publishedTimeText: { simpleText: '1 year ago' },
        ownerText: { runs: [{ text: 'Free Documentary - Nature' }] },
        thumbnail: {
          thumbnails: [{ url: 'https://i.ytimg.com/vi/abc123/hq.jpg' }],
        },
        detailedMetadataSnippets: [
          { snippetText: { runs: [{ text: 'A documentary about red pandas.' }] } },
        ],
      },
    ])

    const hits = parseYouTubeResults(html, 5)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({
      title: 'Red Panda Documentary',
      url: 'https://www.youtube.com/watch?v=abc123',
      snippet: 'A documentary about red pandas.',
      duration: '50:01',
      publisher: 'Free Documentary - Nature',
      published_on: 'YouTube',
      published_at: '1 year ago',
      view_count: 240625,
      embed_url: 'https://www.youtube.com/embed/abc123',
      thumbnail_url: 'https://i.ytimg.com/vi/abc123/hq.jpg',
      provider: 'youtube',
    })
  })

  test('deduplicates by video id and honours the limit', () => {
    const renderer = {
      videoId: 'dup',
      title: { runs: [{ text: 'Same Video' }] },
    }
    const html = youtubeHtml([renderer, renderer])
    expect(parseYouTubeResults(html, 5)).toHaveLength(1)
  })

  test('returns nothing when ytInitialData is missing or broken', () => {
    expect(parseYouTubeResults('<html>no data</html>', 5)).toEqual([])
    expect(
      parseYouTubeResults('<script>var ytInitialData = {broken;</script>', 5),
    ).toEqual([])
  })
})
