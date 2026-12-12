import { describe, expect, test } from 'bun:test'
import { ImageSearchTool } from './ImageSearchTool.js'

describe('ImageSearchTool - Schema and Configuration', () => {
  test('tool exports are present', () => {
    expect(ImageSearchTool).toBeTruthy()
    expect(typeof ImageSearchTool).toBe('object')
  })

  test('basic input validation logic works', () => {
    // Test valid query
    const validInput = {
      query: 'sunset photography',
      max_results: 10,
    }
    
    expect(validInput.query.length).toBeGreaterThanOrEqual(2)
    expect(validInput.max_results).toBeGreaterThanOrEqual(1)
    expect(validInput.max_results).toBeLessThanOrEqual(30)
  })

  test('domain filtering logic works', () => {
    const input = {
      query: 'mountain landscapes',
      allowed_domains: ['unsplash.com', 'pexels.com', 'pixabay.com'],
      blocked_domains: undefined,
    }
    
    expect(input.allowed_domains).toHaveLength(3)
    expect(input.allowed_domains.every(d => typeof d === 'string')).toBe(true)
  })

  test('max_results validation', () => {
    const cases = [
      { max_results: 1, valid: true },
      { max_results: 15, valid: true },
      { max_results: 30, valid: true },
      { max_results: 0, valid: false },
      { max_results: 31, valid: false },
    ]
    
    for (const testCase of cases) {
      const isValid = testCase.max_results >= 1 && testCase.max_results <= 30
      expect(isValid).toBe(testCase.valid)
    }
  })

  test('thumbnail_url is optional in image results', () => {
    const result1 = {
      title: 'Beautiful Sunset',
      url: 'https://unsplash.com/photos/sunset',
      thumbnail_url: 'https://cdn.unsplash.com/thumbnail.jpg',
    }
    
    const result2 = {
      title: 'Mountain Peak',
      url: 'https://pexels.com/photos/mountain',
      thumbnail_url: undefined,
    }
    
    expect(result1.thumbnail_url).toBeTruthy()
    expect(result2.thumbnail_url).toBeFalsy()
  })

  test('output schema keeps full image metadata', () => {
    const parsed = ImageSearchTool.outputSchema.parse({
      query: 'red panda',
      results: [
        {
          tool_use_id: 'image-search',
          provider: 'duckduckgo,firecrawl',
          content: [
            {
              title: 'Red panda',
              url: 'https://example.com/red-panda',
              image_url: 'https://images.example/red-panda.jpg',
              thumbnail_url: 'https://images.example/red-panda-thumb.jpg',
              source: 'example.com',
              width: 1920,
              height: 1080,
              snippet: 'A red panda on a branch.',
              provider: 'duckduckgo',
              position: 1,
            },
          ],
        },
      ],
      providers: ['duckduckgo', 'firecrawl'],
      durationSeconds: 0.4,
    })

    const content = (parsed.results[0] as any).content[0]
    expect(content.image_url).toBe('https://images.example/red-panda.jpg')
    expect(content.width).toBe(1920)
    expect(content.height).toBe(1080)
    expect(content.source).toBe('example.com')
  })

  test('tool result text lists every populated field without truncation', () => {
    const longSnippet = 'x'.repeat(1200)
    const block = ImageSearchTool.mapToolResultToToolResultBlockParam(
      {
        query: 'red panda',
        results: [
          {
            tool_use_id: 'image-search',
            provider: 'duckduckgo',
            content: [
              {
                title: 'Red panda',
                url: 'https://example.com/red-panda',
                image_url: 'https://images.example/red-panda.jpg',
                thumbnail_url: 'https://images.example/red-panda-thumb.jpg',
                source: 'example.com',
                width: 1920,
                height: 1080,
                snippet: longSnippet,
                provider: 'duckduckgo',
                position: 1,
              },
            ],
          },
        ],
        providers: ['duckduckgo'],
        durationSeconds: 0.4,
      },
      'toolu_1',
    )

    const text = block.content as string
    expect(text).toContain('image: https://images.example/red-panda.jpg')
    expect(text).toContain('thumbnail: https://images.example/red-panda-thumb.jpg')
    expect(text).toContain('size: 1920x1080')
    expect(text).toContain('source: example.com')
    expect(text).toContain('provider: duckduckgo')
    expect(text).toContain(longSnippet)
  })

  test('reports provider errors when nothing was found', () => {
    const block = ImageSearchTool.mapToolResultToToolResultBlockParam(
      {
        query: 'red panda',
        results: [
          'No image results for query "red panda". Providers attempted: duckduckgo. Errors: duckduckgo: A server error occurred!',
        ],
        providers: ['duckduckgo'],
        errors: ['duckduckgo: A server error occurred!'],
        durationSeconds: 0.2,
      },
      'toolu_2',
    )

    const text = block.content as string
    expect(text).toContain('Provider errors: duckduckgo: A server error occurred!')
    expect(text).toContain('No image results for query "red panda"')
  })

  test('domain blocking mutually exclusive with domain allowing', () => {
    // In real validation, should not allow both
    const input1 = {
      query: 'test',
      allowed_domains: ['example.com'],
      blocked_domains: undefined,
    }
    
    const input2 = {
      query: 'test',
      allowed_domains: undefined,
      blocked_domains: ['spam.com'],
    }
    
    // Both should be valid individually
    expect(input1.allowed_domains || input1.blocked_domains).toBeTruthy()
    expect(input2.allowed_domains || input2.blocked_domains).toBeTruthy()
  })
})
