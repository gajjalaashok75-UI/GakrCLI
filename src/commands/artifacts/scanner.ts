import { basename } from 'path'
import type { Message } from 'src/types/message.js'

export type ArtifactInfo = {
  toolUseId: string
  filePath: string
  basename: string
  hash?: string
  url?: string
  expiresAt?: string
  rawContent: string
  isError: boolean
}

const URL_REGEX = /https?:\/\/[^\s)"',]+/
const ID_REGEX = /\bid:\s*([A-Za-z0-9_-]+)/
const EXPIRES_REGEX = /\bexpires:\s*([0-9T:.Z+-]+)/

type ToolResultInfo = { content: unknown; is_error?: boolean }

function extractResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(c =>
      typeof c === 'string' ? c : 'text' in c ? (c as { text: string }).text : '',
    )
    .join('')
}

export function extractArtifacts(messages: Message[]): ArtifactInfo[] {
  const resultsById = new Map<string, ToolResultInfo>()

  for (const message of messages) {
    if (message.type !== 'user') continue
    const content = message.message?.content
    if (!Array.isArray(content)) continue

    for (const block of content) {
      if (typeof block !== 'object' || block === null) continue
      if (!('type' in block)) continue
      const b = block as unknown as Record<string, unknown>
      if (b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue
      resultsById.set(b.tool_use_id, {
        content: b.content,
        is_error: b.is_error as boolean | undefined,
      })
    }
  }

  const results: ArtifactInfo[] = []

  for (const message of messages) {
    if (message.type !== 'assistant') continue
    const content = message.message?.content
    if (!Array.isArray(content)) continue

    for (const block of content) {
      if (typeof block !== 'object' || block === null) continue
      if (!('type' in block)) continue
      const b = block as unknown as Record<string, unknown>
      if (b.type !== 'tool_use' || b.name !== 'artifact') continue

      const toolUseId = b.id as string
      const input = b.input as
        | { file_path?: string; action?: string; files?: unknown[] }
        | undefined
      const action = input?.action ?? 'upload'
      if (action !== 'upload' && action !== 'publish') continue

      const resultBlock = resultsById.get(toolUseId)
      if (!resultBlock) continue

      const rawContent = extractResultText(resultBlock.content)
      const isError = resultBlock.is_error === true
      const urlMatch = isError ? null : rawContent.match(URL_REGEX)
      const idMatch = isError ? null : rawContent.match(ID_REGEX)
      const expiresMatch = isError ? null : rawContent.match(EXPIRES_REGEX)
      const filePath =
        input?.file_path ??
        (Array.isArray(input?.files) && input.files.length > 0
          ? `<${input.files.length} files>`
          : '<unknown>')

      results.push({
        toolUseId,
        filePath,
        basename: basename(filePath),
        hash: idMatch?.[1],
        url: urlMatch?.[0],
        expiresAt: expiresMatch?.[1],
        rawContent,
        isError,
      })
    }
  }

  return results.reverse()
}
