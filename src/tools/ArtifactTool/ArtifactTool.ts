import { stat, readFile } from 'fs/promises'
import { z } from 'zod/v4'
import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/index.mjs'
import { buildTool } from 'src/Tool.js'
import { lazySchema } from 'src/utils/lazySchema.js'
import {
  ARTIFACT_TOOL_NAME,
  describeArtifactTool,
  getArtifactToolPrompt,
} from './prompt.js'
import { getArtifactsToken, getUploadUrl } from './config.js'
import { uploadArtifact } from './client.js'
import { renderToolResultMessage } from './UI.js'
import {
  getProvider,
  getProviderNameList,
  getProviderTokenEnvKey,
  listProviders,
  loadPublishedRecords,
  savePublishedRecord,
} from '../../services/artifacts/registry.js'
import {
  getArtifactProviderProject,
  getArtifactProviderToken,
  isArtifactProviderConfigured,
} from '../../services/artifacts/config.js'
import {
  ARTIFACT_PROVIDER_NAMES,
  type PublishInput,
} from '../../services/artifacts/types.js'

const MAX_FILE_BYTES = 10 * 1024 * 1024
const MS_PER_DAY = 24 * 60 * 60 * 1000

const inputSchema = lazySchema(() =>
  z.strictObject({
    action: z
      .enum(['upload', 'publish', 'list_backends', 'list_published'])
      .default('upload')
      .describe(
        'upload: upload an HTML file to the default backend; publish: choose a provider; list_backends: show configured backends; list_published: list locally recorded artifacts.',
      ),
    file_path: z
      .string()
      .describe('Absolute path to a local HTML file to upload/publish.')
      .optional(),
    files: z
      .array(
        z.object({
          name: z.string().min(1),
          data: z.string(),
        }),
      )
      .optional()
      .describe('Optional multi-file/folder publish entries: name plus file content.'),
    backend: z
      .enum(ARTIFACT_PROVIDER_NAMES)
      .optional()
      .describe('Provider to use for publish (netlify or vercel).'),
    project: z
      .string()
      .optional()
      .describe(
        'Existing site ID/name for Netlify or deployment name for Vercel.',
      ),
    ttl: z
      .union([z.literal(7), z.literal(30)])
      .default(7)
      .describe('Lifetime in days. Must be 7 or 30. Default 7.'),
    hash: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/, 'must match ^[A-Za-z0-9_-]{1,128}$')
      .optional()
      .describe(
        'If provided, overwrites the existing artifact with this hash (URL stays stable).',
      ),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>
type ArtifactInput = z.infer<InputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    url: z.string(),
    expiresAt: z.string(),
    error: z.string().optional(),
    backends: z.array(z.unknown()).optional(),
    envTokens: z.record(z.string(), z.boolean()).optional(),
    artifacts: z.array(z.unknown()).optional(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type ArtifactOutput = z.infer<OutputSchema>

function errorOutput(error: string): ArtifactOutput {
  return { id: '', url: '', expiresAt: '', error }
}

export const ArtifactTool = buildTool({
  name: ARTIFACT_TOOL_NAME,
  searchHint:
    'upload html artifact share url cloud publish progress report public link',
  maxResultSizeChars: 2_000,
  shouldDefer: true,
  strict: true,

  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },

  async description() {
    return describeArtifactTool()
  },
  async prompt() {
    return getArtifactToolPrompt()
  },

  isEnabled() {
    return true
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly() {
    return false
  },
  requiresUserInteraction() {
    return true
  },
  userFacingName() {
    return 'Artifact'
  },

  renderToolUseMessage(input: Partial<ArtifactInput>) {
    const action = input.action ?? 'upload'
    if (action === 'list_backends') return 'List artifact backends'
    if (action === 'list_published') return 'List published artifacts'
    const target = input.files?.length
      ? `${input.files.length} files`
      : (input.file_path ?? '...')
    const backendPart = input.backend ? ` (${input.backend})` : ''
    const hashPart = input.hash ? ` (hash=${input.hash})` : ''
    const verb = action === 'publish' ? 'Publish' : 'Upload'
    return `${verb} artifact: ${target}${backendPart}${hashPart}`
  },

  mapToolResultToToolResultBlockParam(
    content: ArtifactOutput,
    toolUseID: string,
  ): ToolResultBlockParam {
    if (content.error) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        is_error: true,
        content: content.error,
      }
    }
    if (!content.url) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: JSON.stringify(content),
      }
    }
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: `Artifact uploaded: ${content.url} (id: ${content.id}, expires: ${content.expiresAt})`,
    }
  },
  renderToolResultMessage,

  async call(input: ArtifactInput) {
    const { action = 'upload', file_path, backend, project, files, hash, ttl } = input

    if (action === 'list_backends') {
      const envTokens: Record<string, boolean> = {
        GAKR_ARTIFACTS_URL: Boolean(process.env.GAKR_ARTIFACTS_URL),
        GAKR_ARTIFACTS_TOKEN: Boolean(process.env.GAKR_ARTIFACTS_TOKEN),
      }
      for (const name of getProviderNameList()) {
        const key = getProviderTokenEnvKey(name)
        envTokens[key] = Boolean(process.env[key])
      }
      return {
        data: {
          id: '',
          url: '',
          expiresAt: '',
          backends: listProviders().map(p => ({
            name: p.name,
            capabilities: p.capabilities,
            configured: isArtifactProviderConfigured(p.name),
            defaultProject: getArtifactProviderProject(p.name) ?? null,
          })),
          envTokens,
        },
      }
    }

    if (action === 'list_published') {
      return {
        data: {
          id: '',
          url: '',
          expiresAt: '',
          artifacts: await loadPublishedRecords(),
        },
      }
    }

    let inputFiles: Array<{ name: string; data: Buffer }> | null = null
    let html: string | undefined

    if (files && files.length > 0) {
      inputFiles = files.map(f => ({
        name: f.name,
        data: Buffer.from(f.data, 'utf8'),
      }))
    } else if (file_path) {
      const fileStat = await stat(file_path).catch(() => null)
      if (!fileStat) {
        return {
          data: errorOutput(`File does not exist or is not readable: ${file_path}`),
        }
      }
      if (!fileStat.isFile()) {
        return {
          data: errorOutput(`Path is not a regular file: ${file_path}`),
        }
      }
      if (fileStat.size > MAX_FILE_BYTES) {
        return {
          data: errorOutput(
            `File is ${fileStat.size} bytes; backend limit is 10MB.`,
          ),
        }
      }
      try {
        html = await readFile(file_path, 'utf8')
      } catch {
        return { data: errorOutput(`Failed to read file: ${file_path}`) }
      }
    } else {
      return {
        data: errorOutput('file_path (or files[]) is required for this tool.'),
      }
    }

    if (action === 'publish') {
      const preferredProvider =
        getProviderNameList().find(name => isArtifactProviderConfigured(name)) ??
        'netlify'
      const providerName = (
        backend ??
        process.env.GAKR_ARTIFACT_PROVIDER ??
        preferredProvider
      )
        .trim()
        .toLowerCase()
      const provider = getProvider(providerName)
      if (!provider) {
        return {
          data: errorOutput(
            `Unknown artifact backend: ${providerName}. Choose one of: ${getProviderNameList().join(', ')}.`,
          ),
        }
      }
      if (inputFiles && !provider.capabilities.zipDeploy) {
        return {
          data: errorOutput(
            `Backend ${provider.name} does not support multi-file publish; use file_path with one HTML file.`,
          ),
        }
      }

      let publishInput: PublishInput
      if (inputFiles) {
        publishInput = { html: '', files: inputFiles }
      } else if (html !== undefined) {
        publishInput = { html }
      } else {
        return { data: errorOutput('No file content to publish.') }
      }

      const providerKey = getProviderTokenEnvKey(provider.name)
      const token = getArtifactProviderToken(provider.name)
      if (!token) {
        return {
          data: errorOutput(
            `No token for backend ${provider.name}. Run /artifacts to configure ${provider.name}, or set ${providerKey}.`,
          ),
        }
      }

      try {
        const result = await provider.publish(publishInput, {
          token,
          projectName: project ?? getArtifactProviderProject(provider.name),
          ttl,
          hash,
        })
        const expiresAt =
          result.expiresAt ?? new Date(Date.now() + ttl * MS_PER_DAY).toISOString()
        // Recording is best-effort; do not fail a publish that already succeeded.
        await savePublishedRecord({
          id: result.id,
          backend: provider.name,
          url: result.url,
          createdAt: new Date().toISOString(),
          expiresAt,
        }).catch(() => undefined)
        return {
          data: { id: result.id, url: result.url, expiresAt },
        }
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        return { data: errorOutput(message) }
      }
    }

    if (inputFiles) {
      return {
        data: errorOutput(
          "Multi-file upload requires action='publish' with a zip-capable backend.",
        ),
      }
    }
    if (html === undefined) {
      return { data: errorOutput('No file content to upload.') }
    }
    try {
      const result = await uploadArtifact({
        html,
        token: getArtifactsToken(),
        uploadUrl: getUploadUrl(),
        hash,
        ttl,
      })
      return { data: result }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      return { data: errorOutput(message) }
    }
  },
})
