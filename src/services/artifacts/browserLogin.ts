/**
 * Browser sign-in flows for artifact publishing backends.
 *
 * - netlify: OAuth ticket flow used by the Netlify CLI. Create a ticket, open
 *   https://app.netlify.com/authorize?response_type=ticket&ticket=..., poll the
 *   ticket until authorized, then exchange it for an access token.
 *   Docs: https://docs.netlify.com/api-and-cli-guides/cli-guides/get-started-with-cli/
 * - vercel: OAuth 2.0 Device Authorization Flow (RFC 8628) used by `vercel login`.
 *   Docs: https://vercel.com/docs/cli/login
 */

import { openBrowser } from '../../utils/browser.js'
import type { ArtifactProviderName } from './types.js'

// Public client IDs from the open-source Netlify and Vercel CLIs.
const NETLIFY_CLIENT_ID =
  'd6f37de6614df7ae58664cfca524744d73807a377f5ee71f1a254f78412e3750'
const VERCEL_CLIENT_ID = 'cl_HYyOPBNtFMfHhaUn9L4QPfTZz6TP47bp'
const NETLIFY_API_BASE = 'https://api.netlify.com/api/v1'
const VERCEL_ISSUER = 'https://vercel.com'
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000
const DEFAULT_POLL_INTERVAL_MS = 1_000

export type BrowserLoginPrompt = {
  url: string
  userCode?: string
}

export type BrowserLoginOptions = {
  onPrompt?: (prompt: BrowserLoginPrompt) => void
  pollIntervalMs?: number
  timeoutMs?: number
  openBrowserImpl?: (url: string) => Promise<boolean>
}

export type BrowserLoginHandle = {
  provider: ArtifactProviderName
  /** Resolves with the access token after the user approves in the browser. */
  result: Promise<{ token: string }>
  cancel: () => void
}

class LoginCancelledError extends Error {
  constructor() {
    super('Sign in cancelled.')
    this.name = 'AbortError'
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new LoginCancelledError())
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new LoginCancelledError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function readError(resp: Response): Promise<string> {
  const text = await resp.text().catch(() => '')
  if (text) {
    try {
      const json = JSON.parse(text) as { error?: string; error_description?: string; message?: string }
      const detail = json.error_description ?? json.message ?? json.error
      if (detail) return `HTTP ${resp.status}: ${detail}`
    } catch {
      // fall through to raw text
    }
  }
  return `HTTP ${resp.status}${text ? ` - ${text}` : ''}`
}

async function netlifyLogin(
  signal: AbortSignal,
  options: BrowserLoginOptions,
): Promise<string> {
  const pollInterval = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const openBrowserImpl = options.openBrowserImpl ?? openBrowser

  const ticketResp = await fetch(
    `${NETLIFY_API_BASE}/oauth/tickets?client_id=${NETLIFY_CLIENT_ID}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'GakrCLI artifact publish' }),
      signal,
    },
  )
  if (!ticketResp.ok) {
    throw new Error(`Netlify sign in failed: ${await readError(ticketResp)}`)
  }
  const ticket = (await ticketResp.json()) as { id?: string }
  if (!ticket.id) {
    throw new Error('Netlify sign in failed: no ticket id returned.')
  }
  const ticketId = ticket.id

  const authUrl = `https://app.netlify.com/authorize?${new URLSearchParams({
    response_type: 'ticket',
    ticket: ticketId,
    utm_source: 'cli',
    utm_campaign: 'integrations',
  }).toString()}`
  options.onPrompt?.({ url: authUrl })
  await openBrowserImpl(authUrl)

  const deadline = Date.now() + timeoutMs
  while (true) {
    if (Date.now() > deadline) {
      throw new Error('Netlify sign in timed out. Run /artifacts to try again.')
    }
    const checkResp = await fetch(
      `${NETLIFY_API_BASE}/oauth/tickets/${encodeURIComponent(ticketId)}`,
      { headers: { Accept: 'application/json' }, signal },
    )
    if (!checkResp.ok) {
      throw new Error(`Netlify sign in failed: ${await readError(checkResp)}`)
    }
    const check = (await checkResp.json()) as { authorized?: boolean }
    if (check.authorized) break
    await sleep(pollInterval, signal)
  }

  const exchangeResp = await fetch(
    `${NETLIFY_API_BASE}/oauth/tickets/${encodeURIComponent(ticketId)}/exchange`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal,
    },
  )
  if (!exchangeResp.ok) {
    throw new Error(`Netlify sign in failed: ${await readError(exchangeResp)}`)
  }
  const exchanged = (await exchangeResp.json()) as { access_token?: string }
  if (!exchanged.access_token) {
    throw new Error('Netlify sign in failed: no access token returned.')
  }
  return exchanged.access_token
}

async function vercelLogin(
  signal: AbortSignal,
  options: BrowserLoginOptions,
): Promise<string> {
  const pollInterval = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const openBrowserImpl = options.openBrowserImpl ?? openBrowser

  const discoveryResp = await fetch(
    `${VERCEL_ISSUER}/.well-known/openid-configuration`,
    {
      headers: { 'Content-Type': 'application/json' },
      signal,
    },
  )
  if (!discoveryResp.ok) {
    throw new Error(`Vercel sign in failed: ${await readError(discoveryResp)}`)
  }
  const discovery = (await discoveryResp.json()) as {
    issuer?: string
    device_authorization_endpoint?: string
    token_endpoint?: string
  }
  if (
    discovery.issuer !== VERCEL_ISSUER ||
    !discovery.device_authorization_endpoint ||
    !discovery.token_endpoint
  ) {
    throw new Error('Vercel sign in failed: invalid authorization server metadata.')
  }

  const deviceResp = await fetch(discovery.device_authorization_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: VERCEL_CLIENT_ID,
      scope: 'openid offline_access',
    }),
    signal,
  })
  if (!deviceResp.ok) {
    throw new Error(`Vercel sign in failed: ${await readError(deviceResp)}`)
  }
  const device = (await deviceResp.json()) as {
    device_code?: string
    user_code?: string
    verification_uri_complete?: string
    expires_in?: number
    interval?: number
  }
  if (!device.device_code || !device.verification_uri_complete) {
    throw new Error('Vercel sign in failed: incomplete device authorization response.')
  }

  const promptUrl = device.verification_uri_complete
  options.onPrompt?.({ url: promptUrl, userCode: device.user_code })
  await openBrowserImpl(promptUrl)

  const serverIntervalMs = (device.interval ?? 5) * 1_000
  let intervalMs =
    options.pollIntervalMs !== undefined
      ? options.pollIntervalMs
      : Math.max(DEFAULT_POLL_INTERVAL_MS, serverIntervalMs)
  const deadline = Date.now() + (device.expires_in ? device.expires_in * 1_000 : timeoutMs)

  while (true) {
    if (Date.now() > deadline) {
      throw new Error('Vercel sign in timed out. Run /artifacts to try again.')
    }
    const tokenResp = await fetch(discovery.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: VERCEL_CLIENT_ID,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: device.device_code,
      }),
      signal,
    })
    const body = (await tokenResp.json().catch(() => ({}))) as {
      access_token?: string
      error?: string
      error_description?: string
    }
    if (tokenResp.ok && body.access_token) {
      return body.access_token
    }
    if (body.error === 'authorization_pending') {
      await sleep(intervalMs, signal)
      continue
    }
    if (body.error === 'slow_down') {
      intervalMs += 5_000
      await sleep(intervalMs, signal)
      continue
    }
    if (body.error === 'access_denied') {
      throw new Error('Vercel sign in was denied in the browser.')
    }
    if (body.error === 'expired_token') {
      throw new Error('Vercel sign in expired. Run /artifacts to try again.')
    }
    throw new Error(
      `Vercel sign in failed: ${body.error_description ?? body.error ?? `HTTP ${tokenResp.status}`}`,
    )
  }
}

export function startBrowserLogin(
  provider: ArtifactProviderName,
  options: BrowserLoginOptions = {},
): BrowserLoginHandle {
  const controller = new AbortController()
  const result = (
    provider === 'netlify'
      ? netlifyLogin(controller.signal, options)
      : vercelLogin(controller.signal, options)
  ).then(token => ({ token }))

  // Avoid an unhandled rejection when the caller cancels or ignores the result.
  result.catch(() => undefined)

  return {
    provider,
    result,
    cancel: () => controller.abort(),
  }
}
