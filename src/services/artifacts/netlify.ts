import { zipFiles, zipSingleFile } from './zip.js'
import type {
  ArtifactProvider,
  ProviderDeployResult,
  PublishInput,
} from './types.js'

const NETLIFY_BASE = 'https://api.netlify.com/api/v1/'
const DEPLOY_LIMIT = { deploysPerMinute: 3, deploysPerDay: 100 }

const NETLIFY_CAPABILITIES = {
  zipDeploy: true,
  expiresAt: false,
  overwriteWithHash: false,
}

type NetlifySite = {
  id?: string
  site_id?: string
  name?: string
  ssl_url?: string
  url?: string
}

type NetlifyDeploy = {
  id?: string
  ssl_url?: string
  deploy_ssl_url?: string
  deploy_url?: string
  url?: string
  state?: string
}

async function responseError(prefix: string, resp: Response): Promise<Error> {
  const text = await resp.text().catch(() => '')
  return new Error(`${prefix}: HTTP ${resp.status}${text ? ` - ${text}` : ''}`)
}

export const NetlifyProvider: ArtifactProvider = {
  name: 'netlify',
  description:
    'Netlify Deploy API (api.netlify.com/api/v1). Creates a site when needed, then uploads a zip deploy. Supports single-file or multi-file publish. Token from Netlify User settings -> Applications -> Personal access tokens.',
  capabilities: NETLIFY_CAPABILITIES,

  async validateToken(token: string): Promise<{ valid: boolean; detail?: string }> {
    try {
      const resp = await fetch(`${NETLIFY_BASE}user`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      if (resp.status === 401 || resp.status === 403) {
        return { valid: false, detail: `Token rejected by Netlify (HTTP ${resp.status}).` }
      }
      if (!resp.ok) return { valid: false, detail: `Unexpected HTTP ${resp.status}.` }
      const user = (await resp.json()) as { id?: string; email?: string }
      return {
        valid: true,
        detail: `Authenticated as ${user.email ?? user.id ?? 'Netlify user'}.`,
      }
    } catch (error) {
      return { valid: false, detail: `Could not reach api.netlify.com: ${String(error)}` }
    }
  },

  async publish(
    input: PublishInput,
    opts: { token: string; projectName?: string; ttl?: 7 | 30; hash?: string },
  ): Promise<ProviderDeployResult> {
    let payload: Buffer
    if (input.files && input.files.length > 0) {
      payload = zipFiles(
        input.files.map(f => ({
          name: f.name,
          data: Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data),
        })),
      )
    } else {
      payload = zipSingleFile(input.html)
    }

    let siteId = opts.projectName?.trim()
    let siteUrl: string | undefined

    if (!siteId) {
      const createResp = await fetch(`${NETLIFY_BASE}sites`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${opts.token}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      })
      if (!createResp.ok) {
        throw await responseError('Netlify site creation failed', createResp)
      }
      const site = (await createResp.json()) as NetlifySite
      siteId = site.site_id ?? site.id
      if (!siteId) {
        throw new Error('Netlify site creation returned no site id.')
      }
      siteUrl =
        site.ssl_url ??
        site.url ??
        (site.name ? `https://${site.name}.netlify.app` : undefined)
    }

    const deployResp = await fetch(
      `${NETLIFY_BASE}sites/${encodeURIComponent(siteId)}/deploys`,
      {
        method: 'POST',
        body: new Uint8Array(payload),
        headers: {
          Authorization: `Bearer ${opts.token}`,
          'Content-Type': 'application/zip',
        },
      },
    )
    if (!deployResp.ok) {
      throw await responseError('Netlify deploy failed', deployResp)
    }

    let deploy = (await deployResp.json()) as NetlifyDeploy

    // Zip deploys can return before the site finishes processing. Wait for the
    // deploy to become ready so the returned live URL works right away.
    if (deploy.state && deploy.state !== 'ready') {
      const deadline = Date.now() + 60_000
      while (deploy.state !== 'ready') {
        if (deploy.state === 'error') {
          throw new Error('Netlify deploy failed: deploy entered the error state.')
        }
        if (Date.now() > deadline) {
          throw new Error('Netlify deploy did not become ready in time.')
        }
        await new Promise(resolve => setTimeout(resolve, 2_000))
        const pollId = deploy.id ?? siteId
        const statusResp = await fetch(
          `${NETLIFY_BASE}deploys/${encodeURIComponent(pollId)}`,
          { headers: { Authorization: `Bearer ${opts.token}` } },
        )
        if (!statusResp.ok) {
          throw await responseError('Netlify deploy status check failed', statusResp)
        }
        deploy = (await statusResp.json()) as NetlifyDeploy
      }
    }

    const url =
      siteUrl ??
      deploy.ssl_url ??
      deploy.deploy_ssl_url ??
      deploy.deploy_url ??
      deploy.url ??
      `https://${siteId}.netlify.app`
    return {
      id: deploy.id ?? siteId,
      url,
      backend: 'netlify',
      expiresAt: null,
    }
  },
}

export { DEPLOY_LIMIT, NETLIFY_CAPABILITIES }
