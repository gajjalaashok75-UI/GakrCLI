export const ARTIFACT_TOOL_NAME = 'artifact'

export async function describeArtifactTool(): Promise<string> {
  return 'Upload or publish an HTML file to a configured backend (netlify/vercel). Actions: upload, publish, list_backends, list_published. Provider tokens from GAKR_ARTIFACT_<PROVIDER>_TOKEN.'
}

export async function getArtifactToolPrompt(): Promise<string> {
  return `Upload or publish an HTML file to a configured backend and receive a public URL plus an internal \`id\` (the "hash"). Supported actions:
- upload (default): upload an HTML file to the configured self-hosted endpoint (GAKR_ARTIFACTS_URL / GAKR_ARTIFACTS_TOKEN; the old gakr default worker is not live).
- publish: set action='publish', backend='netlify'|'vercel'. The provider token comes from /artifacts saved settings or GAKR_ARTIFACT_<PROVIDER>_TOKEN. Return the tool result's url to the user as the live preview link.
- list_backends: enumerate providers, capabilities, and which env vars are set (no secrets returned).
- list_published: list locally recorded published artifacts.

## Inputs
- \`action\` (optional, default 'upload'): one of 'upload', 'publish', 'list_backends', 'list_published'.
- \`file_path\` (required for upload/publish unless \`files\` is given): absolute path to a local HTML file.
- \`files\` (optional, publish): array of \`{ name, data }\` entries for multi-file publish. Requires a zip-capable backend such as netlify.
- \`backend\` (optional, publish): 'netlify' or 'vercel'. Defaults to GAKR_ARTIFACT_PROVIDER or netlify.
- \`project\` (optional): existing site ID/name for Netlify, or deployment/project name for Vercel.
- \`hash\` (optional): if provided, overwrites the artifact with the same hash (URL stays the same).
- \`ttl\` (optional, default \`7\`): artifact lifetime in days. Must be \`7\` or \`30\`.

## Output (upload/publish)
\`{ id, url, expiresAt }\` — \`id\` is the hash (save it for future overwrite calls), \`url\` is publicly accessible. For backends without TTL (Netlify/Vercel), \`expiresAt\` is a local reminder only.

## Notes
- Anyone with the URL can view the artifact — treat the URL as the secret.
- New Vercel projects may enable Deployment Protection (SSO). If the URL asks for a login, disable protection in the Vercel project settings.

## Workflow
1. Use the Write tool to create a local HTML file.
2. Call this tool with its \`file_path\` for a self-hosted upload, or use \`action: 'publish'\` with a chosen backend.
3. If iterating on the same artifact, pass back the \`id\` returned from the first call as \`hash\` so the URL stays stable.

## Errors
The tool surfaces backend error codes verbatim (e.g. \`payload_too_large\`, \`unauthorized\`). If the file does not exist or is not a regular file, the tool returns an \`error\` field without making an HTTP request.`
}
