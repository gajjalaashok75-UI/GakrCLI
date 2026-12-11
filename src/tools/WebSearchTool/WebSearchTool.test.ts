import { describe, expect, test } from 'bun:test'
import type { ProviderOutput } from './providers/types.js'
import { __test } from './WebSearchTool.js'

const { formatProviderOutput } = __test

describe('formatProviderOutput', () => {
  test('keeps the fallback notice as the first result entry', () => {
    const po: ProviderOutput = {
      hits: [{ title: 'Cats', url: 'https://example.com/cats', description: 'About cats.' }],
      providerName: 'duckduckgo',
      durationSeconds: 1.2,
      notice: 'tavily hit its limit. Fell back to duckduckgo.',
    }

    const out = formatProviderOutput(po, 'cat facts')

    expect(out.results[0]).toBe('tavily hit its limit. Fell back to duckduckgo.')
    expect(out.results[1]).toContain('**Cats** — About cats. (https://example.com/cats)')
  })

  test('returns a link block keyed by the provider that answered', () => {
    const po: ProviderOutput = {
      hits: [
        { title: 'A', url: 'https://a.example' },
        { title: 'B', url: 'https://b.example' },
      ],
      providerName: 'brave',
      durationSeconds: 0.5,
    }

    const out = formatProviderOutput(po, 'q')
    const linkBlock = out.results.find(r => typeof r !== 'string')

    expect(linkBlock).toEqual({
      tool_use_id: 'brave-search',
      content: [
        { title: 'A', url: 'https://a.example' },
        { title: 'B', url: 'https://b.example' },
      ],
    })
    expect(out.query).toBe('q')
    expect(out.durationSeconds).toBe(0.5)
  })

  test('reports an explicit empty result set', () => {
    const out = formatProviderOutput(
      { hits: [], providerName: 'duckduckgo', durationSeconds: 0.1 },
      'nothing',
    )

    expect(out.results).toEqual(['No results found.'])
  })

  test('does not add a snippet block when hits have no description', () => {
    const out = formatProviderOutput(
      {
        hits: [{ title: 'A', url: 'https://a.example' }],
        providerName: 'duckduckgo',
        durationSeconds: 0.1,
      },
      'q',
    )

    expect(out.results).toHaveLength(1)
    expect(typeof out.results[0]).toBe('object')
  })
})
