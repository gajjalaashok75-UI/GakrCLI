/**
 * Cloud artifact provider adapters.
 *
 * Supported publish backends:
 *   - netlify  Netlify Deploy API (create site if needed, then upload a zip).
 *   - vercel   Vercel v13 deployment API.
 *
 * Every adapter follows the same contract so the registry and UI stay
 * provider-agnostic:
 *   validateToken(token) - check a token with one API call, never return secrets
 *   publish(input, opts) - publish HTML or files and return { id, url, backend, expiresAt }
 *
 * Provider-specific notes live in the adapter. Each adapter throws descriptive
 * errors so the CLI can surface them to the user.
 */

export type PublishInput = {
  /** HTML string for single-file publish. */
  html: string
  /** Optional multi-file payload. Zip providers bundle it; others reject it. */
  files?: Array<{ name: string; data: Buffer | Uint8Array }>
}

export type ProviderDeployResult = {
  id: string
  url: string
  backend: ArtifactProviderName
  expiresAt?: string | null
}

export interface ArtifactProvider {
  readonly name: ArtifactProviderName
  readonly description: string
  capabilities: {
    zipDeploy: boolean
    expiresAt: boolean
    overwriteWithHash: boolean
  }
  validateToken(token: string): Promise<{ valid: boolean; detail?: string }>
  publish(
    input: PublishInput,
    opts: {
      token: string
      projectName?: string
      ttl?: 7 | 30
      hash?: string
    },
  ): Promise<ProviderDeployResult>
}

export const ARTIFACT_PROVIDER_NAMES = ['netlify', 'vercel'] as const
export type ArtifactProviderName = (typeof ARTIFACT_PROVIDER_NAMES)[number]
