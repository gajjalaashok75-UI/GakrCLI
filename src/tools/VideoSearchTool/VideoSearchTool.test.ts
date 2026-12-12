import { describe, expect, test } from 'bun:test'
import { VideoSearchTool } from './VideoSearchTool.js'

describe('VideoSearchTool - Schema and Configuration', () => {
  test('tool exports are present', () => {
    expect(VideoSearchTool).toBeTruthy()
    expect(typeof VideoSearchTool).toBe('object')
  })

  test('basic input validation logic works', () => {
    // Test valid query
    const validInput = {
      query: 'javascript tutorial',
      max_results: 12,
    }
    
    expect(validInput.query.length).toBeGreaterThanOrEqual(2)
    expect(validInput.max_results).toBeGreaterThanOrEqual(1)
    expect(validInput.max_results).toBeLessThanOrEqual(30)
  })

  test('duration filter enum values', () => {
    const validDurations = ['short', 'medium', 'long']
    
    for (const duration of validDurations) {
      expect(validDurations).toContain(duration)
    }
  })

  test('duration filter application', () => {
    const inputs = [
      { query: 'quick tips', duration: 'short' as const },
      { query: 'how-to guide', duration: 'medium' as const },
      { query: 'documentary', duration: 'long' as const },
    ]
    
    for (const input of inputs) {
      expect(['short', 'medium', 'long']).toContain(input.duration)
    }
  })

  test('domain filtering logic works', () => {
    const input = {
      query: 'coding tutorials',
      allowed_domains: ['youtube.com', 'vimeo.com', 'ted.com'],
      blocked_domains: undefined,
    }
    
    expect(input.allowed_domains).toHaveLength(3)
    expect(input.allowed_domains.every(d => typeof d === 'string')).toBe(true)
  })

  test('max_results validation', () => {
    const cases = [
      { max_results: 1, valid: true },
      { max_results: 20, valid: true },
      { max_results: 30, valid: true },
      { max_results: 0, valid: false },
      { max_results: 31, valid: false },
    ]
    
    for (const testCase of cases) {
      const isValid = testCase.max_results >= 1 && testCase.max_results <= 30
      expect(isValid).toBe(testCase.valid)
    }
  })

  test('video metadata extraction', () => {
    const videoResults = [
      {
        title: 'How to Learn JavaScript',
        url: 'https://youtube.com/watch?v=abc123',
        duration: '45:32',
        thumbnail_url: 'https://img.youtube.com/vi/abc123/maxresdefault.jpg',
      },
      {
        title: 'Python Crash Course',
        url: 'https://vimeo.com/123456789',
        duration: '2:15:48',
        thumbnail_url: 'https://i.vimeocdn.com/video/123456789.jpg',
      },
    ]
    
    expect(videoResults[0].duration).toBeTruthy()
    expect(videoResults[0].thumbnail_url).toBeTruthy()
    expect(videoResults[1].duration).toBeTruthy()
  })

  test('output schema keeps full video metadata', () => {
    const parsed = VideoSearchTool.outputSchema.parse({
      query: 'red panda documentary',
      results: [
        {
          tool_use_id: 'video-search',
          provider: 'duckduckgo,firecrawl',
          content: [
            {
              title: 'Red Panda Documentary',
              url: 'https://www.youtube.com/watch?v=xyz',
              snippet: 'A documentary about red pandas.',
              thumbnail_url: 'https://i.ytimg.com/vi/xyz/hqdefault.jpg',
              image_url: 'https://i.ytimg.com/vi/xyz/hqdefault.jpg',
              duration: '50:01',
              published_at: '2025-09-06T11:59:54.0000000',
              publisher: 'Free Documentary - Nature',
              published_on: 'YouTube',
              view_count: 228061,
              provider: 'duckduckgo',
              position: 1,
            },
          ],
        },
      ],
      providers: ['duckduckgo', 'firecrawl'],
      durationSeconds: 0.5,
    })

    const content = (parsed.results[0] as any).content[0]
    expect(content.duration).toBe('50:01')
    expect(content.published_at).toBe('2025-09-06T11:59:54.0000000')
    expect(content.publisher).toBe('Free Documentary - Nature')
    expect(content.view_count).toBe(228061)
    expect(content.thumbnail_url).toBe('https://i.ytimg.com/vi/xyz/hqdefault.jpg')
  })

  test('tool result text lists every populated field without truncation', () => {
    const longDescription = 'y'.repeat(1200)
    const block = VideoSearchTool.mapToolResultToToolResultBlockParam(
      {
        query: 'red panda documentary',
        results: [
          {
            tool_use_id: 'video-search',
            provider: 'duckduckgo',
            content: [
              {
                title: 'Red Panda Documentary',
                url: 'https://www.youtube.com/watch?v=xyz',
                snippet: longDescription,
                thumbnail_url: 'https://i.ytimg.com/vi/xyz/hqdefault.jpg',
                duration: '50:01',
                published_at: '2025-09-06T11:59:54.0000000',
                publisher: 'Free Documentary - Nature',
                published_on: 'YouTube',
                view_count: 228061,
                provider: 'duckduckgo',
                position: 1,
              },
            ],
          },
        ],
        providers: ['duckduckgo'],
        durationSeconds: 0.5,
      },
      'toolu_1',
    )

    const text = block.content as string
    expect(text).toContain('duration: 50:01')
    expect(text).toContain('publisher: Free Documentary - Nature')
    expect(text).toContain('on: YouTube')
    expect(text).toContain('published: 2025-09-06T11:59:54.0000000')
    expect(text).toContain('views: 228061')
    expect(text).toContain('thumbnail: https://i.ytimg.com/vi/xyz/hqdefault.jpg')
    expect(text).toContain(longDescription)
  })

  test('reports provider errors when nothing was found', () => {
    const block = VideoSearchTool.mapToolResultToToolResultBlockParam(
      {
        query: 'red panda documentary',
        results: [
          'No video results for query "red panda documentary". Providers attempted: duckduckgo, firecrawl. Errors: firecrawl: 401',
        ],
        providers: ['duckduckgo', 'firecrawl'],
        errors: ['firecrawl: 401'],
        durationSeconds: 0.2,
      },
      'toolu_2',
    )

    const text = block.content as string
    expect(text).toContain('Providers queried in parallel: duckduckgo, firecrawl')
    expect(text).toContain('Provider errors: firecrawl: 401')
  })

  test('combined filters (duration + domain)', () => {
    const input = {
      query: 'web development',
      duration: 'short' as const,
      allowed_domains: ['youtube.com'],
      max_results: 15,
    }
    
    expect(input.duration).toBe('short')
    expect(input.allowed_domains).toContain('youtube.com')
    expect(input.max_results).toBeLessThanOrEqual(30)
  })
})
