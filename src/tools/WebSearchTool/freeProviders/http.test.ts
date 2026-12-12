import { describe, expect, test } from 'bun:test'
import {
  extractBalancedJson,
  formatDuration,
  isBlockedResponse,
  resolveBingUrl,
  stripTags,
} from './http.js'

describe('resolveBingUrl', () => {
  test('unwraps the /ck/a base64 hop', () => {
    const target = 'https://example.org/some/page?x=1'
    const encoded = Buffer.from(target).toString('base64url')
    expect(
      resolveBingUrl(`https://www.bing.com/ck/a?!&&p=abc&u=a1${encoded}&ntb=1`),
    ).toBe(target)
  })

  test('decodes &amp; before parsing', () => {
    const target = 'https://example.org/page?a=1&b=2'
    const encoded = Buffer.from(target).toString('base64url')
    expect(
      resolveBingUrl(
        `https://www.bing.com/ck/a?!&amp;&amp;p=abc&amp;u=a1${encoded}&amp;ntb=1`,
      ),
    ).toBe(target)
  })

  test('keeps plain https links', () => {
    expect(resolveBingUrl('https://example.net/plain')).toBe('https://example.net/plain')
  })

  test('drops Bing-internal links without a target', () => {
    expect(resolveBingUrl('https://www.bing.com/images/search?q=x')).toBeUndefined()
  })
})

describe('formatDuration', () => {
  test('normalizes hours, minutes and seconds', () => {
    expect(formatDuration('00:45')).toBe('0:45')
    expect(formatDuration('8:32')).toBe('8:32')
    expect(formatDuration('01:02:03')).toBe('1:02:03')
    expect(formatDuration(undefined)).toBeUndefined()
  })
})

describe('isBlockedResponse', () => {
  test('treats DuckDuckGo block pages and rate limits as blocked', () => {
    expect(isBlockedResponse(202, '')).toBe(true)
    expect(isBlockedResponse(429, '')).toBe(true)
    expect(
      isBlockedResponse(200, 'DDG detected an anomaly in the request'),
    ).toBe(true)
  })

  test('does not flag a normal result page', () => {
    expect(isBlockedResponse(200, '<ol id="b_results"></ol>')).toBe(false)
  })
})

describe('extractBalancedJson', () => {
  test('stops at the matching closing brace', () => {
    const html = 'var ytInitialData = {"a":{"b":"}{"}};tail'
    expect(extractBalancedJson(html, 0)).toBe('{"a":{"b":"}{"}}')
  })

  test('returns undefined when there is no object', () => {
    expect(extractBalancedJson('no json here', 0)).toBeUndefined()
  })
})

describe('stripTags', () => {
  test('removes markup and decodes entities', () => {
    expect(stripTags('<strong>Red</strong> Panda &amp; friends')).toBe(
      'Red Panda & friends',
    )
  })
})
