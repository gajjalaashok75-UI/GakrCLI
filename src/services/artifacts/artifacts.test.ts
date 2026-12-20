import { afterEach, describe, expect, mock, test } from 'bun:test'
import { NetlifyProvider } from './netlify.js'
import { VercelProvider } from './vercel.js'
import { getProvider, getProviderNameList, listProviders } from './registry.js'
import { MAX_ARCHIVE_FILES, zipFiles } from './zip.js'

const originalFetch = globalThis.fetch

function jsonResponse(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('artifact providers', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  test('registry exposes only netlify and vercel and rejects unknown names', () => {
    expect(getProviderNameList()).toEqual(['netlify', 'vercel'])
    expect(listProviders().map(p => p.name)).toEqual(['netlify', 'vercel'])
    expect(getProvider('netlify')?.name).toBe('netlify')
    expect(getProvider('vercel')?.name).toBe('vercel')
    expect(getProvider('gakr')).toBeUndefined()
    expect(getProvider('toString')).toBeUndefined()
  })

  test('Netlify validates the token against the user endpoint', async () => {
    const fetchMock = mock((url: string | URL | Request) => {
      expect(url).toBe('https://api.netlify.com/api/v1/user')
      return Promise.resolve(jsonResponse({ email: 'user@example.com' }))
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const result = await NetlifyProvider.validateToken('token')
    expect(result).toEqual({
      valid: true,
      detail: 'Authenticated as user@example.com.',
    })
  })

  test('Netlify creates a site and sends a zip deploy with the right headers', async () => {
    const requests: { url: string; init?: RequestInit }[] = []
    const fetchMock = mock((url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), init })
      if (requests.length === 1) {
        return Promise.resolve(
          jsonResponse({
            id: 'site-1',
            ssl_url: 'https://my-site.netlify.app',
          }),
        )
      }
      return Promise.resolve(
        jsonResponse({
          id: 'deploy-1',
          ssl_url: 'https://my-site.netlify.app',
        }),
      )
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const result = await NetlifyProvider.publish(
      { html: '<h1>hello</h1>' },
      { token: 'token' },
    )

    expect(requests[0]!.url).toBe('https://api.netlify.com/api/v1/sites')
    expect(requests[0]!.init?.method).toBe('POST')
    expect(requests[0]!.init?.headers).toMatchObject({
      Authorization: 'Bearer token',
      'Content-Type': 'application/json',
    })
    expect(requests[1]!.url).toBe(
      'https://api.netlify.com/api/v1/sites/site-1/deploys',
    )
    expect(requests[1]!.init?.method).toBe('POST')
    expect(requests[1]!.init?.headers).toMatchObject({
      Authorization: 'Bearer token',
      'Content-Type': 'application/zip',
    })
    expect(requests[1]!.init?.body).toBeInstanceOf(Uint8Array)
    expect(result).toEqual({
      id: 'deploy-1',
      url: 'https://my-site.netlify.app',
      backend: 'netlify',
      expiresAt: null,
    })
  })

  test('Netlify zips multi-file input without double base64 encoding', async () => {
    const requests: RequestInit[] = []
    const fetchMock = mock((_url: string | URL | Request, init?: RequestInit) => {
      requests.push(init ?? {})
      if (requests.length === 1) {
        return Promise.resolve(jsonResponse({ id: 'site-1' }))
      }
      return Promise.resolve(jsonResponse({ id: 'deploy-1' }))
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    await NetlifyProvider.publish(
      {
        html: '',
        files: [
          { name: 'index.html', data: Buffer.from('<h1>hi</h1>', 'utf8') },
          { name: 'app.js', data: Buffer.from('console.log(1)', 'utf8') },
        ],
      },
      { token: 'token' },
    )

    expect(requests[1]!.body).toBeInstanceOf(Uint8Array)
    expect((requests[1]!.body as Uint8Array).byteLength).toBeGreaterThan(20)
  })

  test('Vercel adds https to alias URLs', async () => {
    const fetchMock = mock(() =>
      Promise.resolve(jsonResponse({ id: 'dpl_1', alias: ['my-app.vercel.app'] })),
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const result = await VercelProvider.publish(
      { html: '<h1>hello</h1>' },
      { token: 'token' },
    )

    expect(result).toEqual({
      id: 'dpl_1',
      url: 'https://my-app.vercel.app',
      backend: 'vercel',
      expiresAt: null,
    })
  })

  test('zipFiles rejects too many files and unsafe names', () => {
    const files = Array.from({ length: MAX_ARCHIVE_FILES + 1 }, (_, i) => ({
      name: `file-${i}.html`,
      data: Buffer.from('x'),
    }))
    expect(() => zipFiles(files)).toThrow(/Too many files/)
    expect(() =>
      zipFiles([{ name: '../secret', data: Buffer.from('x') }]),
    ).toThrow(/Invalid archive entry path/)
  })
})
