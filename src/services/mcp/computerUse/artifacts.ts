/**
 * On-disk artifacts for Computer Use (screenshots the caller asks to keep).
 *
 * Lives in `.agent_tmp/.computer-use-tmp/` beside the project — inside the
 * existing `.agent_tmp/` scratch directory that git already ignores.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const COMPUTER_USE_OUTPUT_DIR = path.join(
  '.agent_tmp',
  '.computer-use-tmp',
)

const MAX_ARTIFACT_NAME_LENGTH = 120

let ensured = false

function ensureOutputDir(): void {
  if (ensured) return
  mkdirSync(COMPUTER_USE_OUTPUT_DIR, { recursive: true })
  ensured = true
}

/**
 * Pick the real extension from the image magic bytes. The Windows bridge
 * encodes JPEG, and a JPEG named .png misleads both the user and any tool
 * that later opens the file.
 */
function extensionFor(base64: string): string {
  const head = Buffer.from(base64.slice(0, 16), 'base64')
  if (head[0] === 0x89 && head[1] === 0x50) return '.png'
  if (head[0] === 0xff && head[1] === 0xd8) return '.jpg'
  return '.png'
}

/** Sanitize a caller-supplied name and force an image extension. */
function sanitizeFileName(input: string, ext: string): string {
  // Strip path segments up front so ".." can't survive as ".._.._evil" and
  // "/" can't fold subdirs into the path. We still run the character filter
  // after to handle shell metacharacters and whitespace.
  const basenameOnly = path.basename(String(input ?? '').trim())
  const safe = basenameOnly
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, MAX_ARTIFACT_NAME_LENGTH)
  const stripped = safe.replace(/\.(png|jpe?g)$/i, '')
  return `${stripped}${ext}`
}

/**
 * Write a base64 PNG/JPEG screenshot to the output directory.
 * Returns the absolute-ish path so it can be reported back to the caller.
 */
export function saveScreenshotArtifact(
  base64: string,
  requestedName?: string,
): string {
  ensureOutputDir()
  const name = sanitizeFileName(
    requestedName?.trim() || `screenshot-${Date.now()}`,
    extensionFor(base64),
  )
  const filePath = path.join(COMPUTER_USE_OUTPUT_DIR, name)
  writeFileSync(filePath, Buffer.from(base64, 'base64'))
  return filePath
}
