import { describe, expect, test } from 'bun:test'
import { MAX_MARKDOWN_LENGTH, truncateMarkdownContent } from './utils.js'
import { WebFetchTool } from './WebFetchTool.js'

describe('WebFetch optional prompt', () => {
  test('accepts a URL with no prompt', () => {
    const parsed = WebFetchTool.inputSchema.safeParse({
      url: 'https://example.com',
    })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.prompt).toBeUndefined()
  })

  test('still accepts a prompt', () => {
    const parsed = WebFetchTool.inputSchema.safeParse({
      url: 'https://example.com',
      prompt: 'summarize',
    })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.prompt).toBe('summarize')
  })

  test('still rejects an unknown input field', () => {
    const parsed = WebFetchTool.inputSchema.safeParse({
      url: 'https://example.com',
      raw: true,
    })
    expect(parsed.success).toBe(false)
  })
})

describe('raw fetched content (no prompt)', () => {
  test('returns the markdown unchanged when under the limit', () => {
    const content = '# Title\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[link](https://x.test)'
    expect(truncateMarkdownContent(content)).toBe(content)
  })

  test('truncates at the markdown budget', () => {
    const content = 'a'.repeat(MAX_MARKDOWN_LENGTH + 10)
    const output = truncateMarkdownContent(content)
    expect(output.startsWith('a'.repeat(MAX_MARKDOWN_LENGTH))).toBe(true)
    expect(output.endsWith('[Content truncated due to length...]')).toBe(true)
  })
})
