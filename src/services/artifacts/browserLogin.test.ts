import { afterEach, describe, expect, mock, test } from 'bun:test'
import { startBrowserLogin } from './browserLogin.js'

const originalFetch = globalThis.fetch

function jsonResponse(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('startBrowserLogin', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  test('Netlify ticket flow opens browser, polls ticket, and exchanges token', async () => {
    const requests: { url: string; method: string }[] = []
    let ticketChecks = 0
    const fetchMock = mock((url: string | URL | Request, init?: RequestInit) => {
      const value = String(url)
      const method = init?.method ?? 'GET'
      requests.push({ url: value, method })
      if (value.includes('/oauth/tickets?client_id=')) {
        return Promise.resolve(jsonResponse({ id: 'ticket-1' }, 201))
      }
      if (value.endsWith('/oauth/tickets/ticket-1')) {
        ticketChecks += 1
        return Promise.resolve(jsonResponse({ id: 'ticket-1', authorized: ticketChecks >= 2 }))
      }
      if (value.endsWith('/oauth/tickets/ticket-1/exchange')) {
        return Promise.resolve(jsonResponse({ access_token: 'nfp-token-1' }, 201))
      }
      return Promise.reject(new Error(`unexpected fetch: ${method} ${value}`))
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const opened: string[] = []
    const prompts: string[] = []
    const handle = startBrowserLogin('netlify', {
      pollIntervalMs: 1,
      timeoutMs: 2_000,
      openBrowserImpl: async url => {
        opened.push(url)
        return true
      },
      onPrompt: prompt => prompts.push(prompt.url),
    })

    const result = await handle.result
    expect(result).toEqual({ token: 'nfp-token-1' })
    expect(opened).toHaveLength(1)
    expect(prompts[0]).toContain('https://app.netlify.com/authorize?')
    expect(prompts[0]).toContain('response_type=ticket')
    expect(prompts[0]).toContain('ticket=ticket-1')
    expect(requests.map(r => `${r.method} ${r.url}`)).toEqual([
      expect.stringContaining('POST https://api.netlify.com/api/v1/oauth/tickets?client_id='),
      'GET https://api.netlify.com/api/v1/oauth/tickets/ticket-1',
      'GET https://api.netlify.com/api/v1/oauth/tickets/ticket-1',
      'POST https://api.netlify.com/api/v1/oauth/tickets/ticket-1/exchange',
    ])
  })

  test('Vercel device flow polls until authorization completes', async () => {
    let tokenCalls = 0
    const fetchMock = mock((url: string | URL | Request) => {
      const value = String(url)
      if (value.endsWith('/.well-known/openid-configuration')) {
        return Promise.resolve(
          jsonResponse({
            issuer: 'https://vercel.com',
            device_authorization_endpoint: 'https://vercel.com/oauth/device',
            token_endpoint: 'https://vercel.com/oauth/token',
          }),
        )
      }
      if (value === 'https://vercel.com/oauth/device') {
        return Promise.resolve(
          jsonResponse({
            device_code: 'device-1',
            user_code: 'ABCD-1234',
            verification_uri: 'https://vercel.com/device',
            verification_uri_complete: 'https://vercel.com/device?code=ABCD-1234',
            expires_in: 60,
            interval: 5,
          }),
        )
      }
      if (value === 'https://vercel.com/oauth/token') {
        tokenCalls += 1
        if (tokenCalls === 1) {
          return Promise.resolve(jsonResponse({ error: 'authorization_pending' }))
        }
        return Promise.resolve(jsonResponse({ access_token: 'vc-token-1' }))
      }
      return Promise.reject(new Error(`unexpected fetch: ${value}`))
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const opened: string[] = []
    const prompts: { url: string; userCode?: string }[] = []
    const handle = startBrowserLogin('vercel', {
      pollIntervalMs: 1,
      timeoutMs: 2_000,
      openBrowserImpl: async url => {
        opened.push(url)
        return true
      },
      onPrompt: prompt => prompts.push(prompt),
    })

    const result = await handle.result
    expect(result).toEqual({ token: 'vc-token-1' })
    expect(opened).toEqual(['https://vercel.com/device?code=ABCD-1234'])
    expect(prompts).toEqual([
      { url: 'https://vercel.com/device?code=ABCD-1234', userCode: 'ABCD-1234' },
    ])
    expect(tokenCalls).toBe(2)
  })

  test('Netlify cancel rejects with AbortError', async () => {
    globalThis.fetch = mock((url: string | URL | Request) => {
      if (String(url).includes('/oauth/tickets?client_id=')) {
        return Promise.resolve(jsonResponse({ id: 'ticket-1' }, 201))
      }
      return Promise.resolve(jsonResponse({ id: 'ticket-1', authorized: false }))
    }) as unknown as typeof fetch

    const handle = startBrowserLogin('netlify', {
      pollIntervalMs: 60_000,
      timeoutMs: 120_000,
      openBrowserImpl: async () => true,
    })
    // Let the ticket request and first poll start, then cancel while sleeping.
    await Bun.sleep(20)
    handle.cancel()

    await expect(handle.result).rejects.toThrow(/cancelled/i)
  })
})
