import { describe, expect, test } from 'bun:test'
import type { ProviderOutput } from './providers/types.js'
import { __test, WebSearchTool } from './WebSearchTool.js'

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
    expect(out.results[1]).toMatchObject({
      content: [
        {
          title: 'Cats',
          url: 'https://example.com/cats',
          description: 'About cats.',
          provider: 'duckduckgo',
          position: 1,
        },
      ],
    })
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

    expect(linkBlock).toMatchObject({
      tool_use_id: 'brave-search',
      provider: 'brave',
      content: [
        { title: 'A', url: 'https://a.example', provider: 'brave', position: 1 },
        { title: 'B', url: 'https://b.example', provider: 'brave', position: 2 },
      ],
    })
    expect(out.query).toBe('q')
    expect(out.provider).toBe('brave')
    expect(out.durationSeconds).toBe(0.5)
  })

  test('reports an explicit empty result set', () => {
    const out = formatProviderOutput(
      { hits: [], providerName: 'duckduckgo', durationSeconds: 0.1 },
      'nothing',
    )

    expect(out.results).toEqual(['No results found.'])
  })

  test('keeps provider description and source in the structured hits', () => {
    const po: ProviderOutput = {
      hits: [
        {
          title: 'Snow leopard - Wikipedia',
          url: 'https://en.wikipedia.org/wiki/Snow_leopard',
          description: 'The snow leopard is a felid native to mountain ranges.',
          source: 'en.wikipedia.org',
        },
      ],
      providerName: 'duckduckgo',
      durationSeconds: 0.3,
    }

    const out = formatProviderOutput(po, 'snow leopard')
    const block = out.results.find(r => typeof r !== 'string') as any

    expect(block.content[0]).toMatchObject({
      description: 'The snow leopard is a felid native to mountain ranges.',
      source: 'en.wikipedia.org',
    })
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

  test('renders every hit field as readable text, not a JSON blob', () => {
    const longDescription = 'z'.repeat(1200)
    const out = formatProviderOutput(
      {
        hits: [
          {
            title: 'Snow leopard - Wikipedia',
            url: 'https://en.wikipedia.org/wiki/Snow_leopard',
            description: longDescription,
            source: 'en.wikipedia.org',
          },
        ],
        providerName: 'duckduckgo',
        durationSeconds: 0.3,
      },
      'snow leopard',
    )

    const block = WebSearchTool.mapToolResultToToolResultBlockParam(out, 'toolu_1')
    const text = block.content as string

    expect(text).toContain('Provider: duckduckgo')
    expect(text).toContain('1. Snow leopard - Wikipedia — https://en.wikipedia.org/wiki/Snow_leopard')
    expect(text).toContain('source: en.wikipedia.org')
    expect(text).toContain(longDescription)
    expect(text).not.toContain('Links: [')
  })
})
