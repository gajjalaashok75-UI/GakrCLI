import { existsSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'bun:test'
import {
  COMPUTER_USE_OUTPUT_DIR,
  saveScreenshotArtifact,
} from 'src/services/mcp/computerUse/artifacts.js';

// 1x1 transparent PNG.
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

afterAll(() => {
  rmSync(COMPUTER_USE_OUTPUT_DIR, { recursive: true, force: true })
})

describe('computer-use screenshot artifacts', () => {
  it('writes a decodable PNG under .agent_tmp/.computer-use-tmp', () => {
    const filePath = saveScreenshotArtifact(PNG_B64, 'unit-test-shot')

    expect(filePath).toContain(path.join('.agent_tmp', '.computer-use-tmp'))
    expect(filePath.endsWith('.png')).toBe(true)
    expect(existsSync(filePath)).toBe(true)

    // Round-trips to the exact bytes of the source image.
    const written = readFileSync(filePath)
    expect(written.equals(Buffer.from(PNG_B64, 'base64'))).toBe(true)
  })

  it('sanitizes a caller-supplied name and keeps the image extension', () => {
    // Path traversal and shell metacharacters must not reach the filesystem.
    const filePath = saveScreenshotArtifact(PNG_B64, '../../evil name?.png')

    expect(path.basename(filePath)).toBe('evil_name_.png')
    expect(filePath).not.toContain('..')
    expect(existsSync(filePath)).toBe(true)
  })

  it('names a JPEG capture .jpg instead of a wrong .png', () => {
    // 1x1 JPEG — the Windows bridge encodes JPEG, not PNG.
    const jpeg =
      '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='
    const filePath = saveScreenshotArtifact(jpeg, 'jpeg-shot')

    expect(path.basename(filePath)).toBe('jpeg-shot.jpg')
    expect(existsSync(filePath)).toBe(true)
  })

  it('generates a timestamped name when none is supplied', () => {
    const filePath = saveScreenshotArtifact(PNG_B64)

    expect(path.basename(filePath)).toMatch(/^screenshot-\d+\.png$/)
    expect(existsSync(filePath)).toBe(true)
  })
})
