import type {
  ArtifactProvider,
  ProviderDeployResult,
  PublishInput,
} from './types.js'

const VERCEL_DEPLOYMENTS_ENDPOINT = 'https://api.vercel.com/v13/deployments'

const VERCEL_CAPABILITIES = {
  zipDeploy: false,
  expiresAt: false,
  overwriteWithHash: false,
}

export const VercelProvider: ArtifactProvider = {
  name: 'vercel',
  description:
    'Vercel v13 deployment API (api.vercel.com/v13/deployments) with files encoded as base64. Token from vercel.com/account/settings/tokens.',
  capabilities: VERCEL_CAPABILITIES,

  async validateToken(token: string): Promise<{ valid: boolean; detail?: string }> {
    try {
      const resp = await fetch('https://api.vercel.com/v2/user', {
        headers: { Authorization: `Bearer ${token}` },
      })
      if (resp.status === 401 || resp.status === 403) {
        return { valid: false, detail: `Token rejected by Vercel (HTTP ${resp.status}).` }
      }
      if (!resp.ok) return { valid: false, detail: `Unexpected HTTP ${resp.status}.` }
      const user = (await resp.json()) as {
        user?: { username?: string; name?: string }
        username?: string
      }
      const who = user.user?.username ?? user.user?.name ?? user.username ?? 'Vercel user'
      return { valid: true, detail: `Authenticated as ${who}.` }
    } catch (error) {
      return { valid: false, detail: `Could not reach api.vercel.com: ${String(error)}` }
    }
  },

  async publish(
    input: PublishInput,
    opts: { token: string; projectName?: string; ttl?: 7 | 30; hash?: string },
  ): Promise<ProviderDeployResult> {
    const base64 = Buffer.from(input.html, 'utf8').toString('base64')

    // Vercel project names must be lowercase and URL-safe.
    const rawName = opts.projectName?.trim().toLowerCase() || 'artifact-deployment'
    const name =
      rawName
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 100) || 'artifact-deployment'
    const body = {
      name,
      files: [{ file: 'index.html', data: base64, encoding: 'base64' }],
      target: 'production',
      projectSettings: { framework: null },
    }

    const resp = await fetch(VERCEL_DEPLOYMENTS_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${opts.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })

    if (!resp.ok) {
      const text = await resp.text().catch(() => '')
      throw new Error(`Vercel publish failed: HTTP ${resp.status}${text ? ` - ${text}` : ''}`)
    }

    const data = (await resp.json()) as { id?: string; url?: string; alias?: string[] }
    const alias = data.alias?.[0]
    // Prefer the stable production alias over the per-deployment preview URL.
    const url = alias
      ? `https://${alias}`
      : data.url
        ? `https://${data.url}`
        : `https://${name}.vercel.app`
    return {
      id: data.id ?? 'unknown',
      url,
      backend: 'vercel',
      expiresAt: null,
    }
  },
}

export { VERCEL_CAPABILITIES }
