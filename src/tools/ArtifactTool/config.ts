/**
 * Cloud Artifacts service configuration.
 * Endpoint + token are no longer shipped with hardcoded production defaults: the
 * default gakr host (https://cloud-artifacts.gakr.workers.dev) returns HTTP 404 /
 * Cloudflare error 1042 and serves no worker, so it must never be baked in as a
 * zero-config default. Both are env-driven (GAKR_ARTIFACTS_URL /
 * GAKR_ARTIFACTS_TOKEN) and self-hosted deployments provide their own values.
 * Callers must handle the "not configured" case rather than uploading blindly.
 */
export function getArtifactsToken(): string {
  const token = process.env.GAKR_ARTIFACTS_TOKEN
  if (!token) {
    throw new Error(
      'No artifact upload token configured. Set GAKR_ARTIFACTS_TOKEN (per-provider tokens use GAKR_ARTIFACT_<PROVIDER>_TOKEN) or configure a backend.',
    )
  }
  return token
}

export function getArtifactsBaseUrl(): string {
  const url = process.env.GAKR_ARTIFACTS_URL
  if (!url) {
    throw new Error(
      'No artifact upload endpoint configured. Set GAKR_ARTIFACTS_URL to your own cloud-artifacts deployment (e.g. https://artifacts.example.com).',
    )
  }
  return url
}

/** Strip trailing slash so `${base}/upload` is well-formed. */
export function getUploadUrl(): string {
  const base = getArtifactsBaseUrl()
  return base.endsWith('/') ? `${base}upload` : `${base}/upload`
}
