import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/index.mjs'
import { Ajv } from 'ajv'
import { z } from 'zod/v4'
import { buildTool, type ToolDef, type ValidationResult } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'
import type { PermissionResult } from '../../types/permissions.js'
import { isOutputLineTruncated } from '../../utils/terminal.js'
import { DESCRIPTION, PROMPT } from './prompt.js'
import {
  renderToolResultMessage,
  renderToolUseMessage,
  renderToolUseProgressMessage,
} from './UI.js'

// Allow any input object since MCP tools define their own schemas
export const inputSchema = lazySchema(() => z.object({}).passthrough())
type InputSchema = ReturnType<typeof inputSchema>

// MCP tools can return either a plain string or an array of content blocks
// (text, images, etc.). The outputSchema must reflect both shapes so the model
// knows rich content is possible. Loose objects keep provider-specific block
// fields (image source, resource links) instead of stripping them on parse.
export const outputSchema = lazySchema(() =>
  z.union([
    z.string().describe('MCP tool execution result as text'),
    z
      .array(
        z.looseObject({
          type: z.string(),
          text: z.string().optional(),
        }),
      )
      .describe('MCP tool execution result as content blocks'),
  ]),
)
type OutputSchema = ReturnType<typeof outputSchema>

export type Output = z.infer<OutputSchema>

// Re-export MCPProgress from centralized types to break import cycles
export type { MCPProgress } from '../../types/tools.js'

const ajv = new Ajv({ strict: false })
const ajv2019 = new (require('ajv/dist/2019'))({ strict: false })
const ajv2020 = new (require('ajv/dist/2020'))({ strict: false })

// Cache compiled validators to avoid recompiling on every validateInput call.
// AJV compilation is expensive — schemas don't change between calls.
// Uses WeakMap to allow garbage collection of schemas from disconnected/refreshed
// MCP tools, preventing memory leaks from accumulating strong references.
const compiledValidatorCache = new WeakMap<object, ReturnType<typeof ajv.compile>>()

function getCompiledValidator(schema: object) {
  let validator = compiledValidatorCache.get(schema)
  if (!validator) {
    const record = schema as Record<string, unknown>
    const $schema = '$schema' in record ? record['$schema'] : undefined
    const usesNewerKeywords =
      !$schema && (
        'prefixItems' in record ||
        'dependentRequired' in record ||
        '$defs' in record
      )

    // Pick the AJV engine that best supports the schema's keywords.
    // - prefixItems + items:false is only handled correctly by the 2020 engine.
    // - dependentRequired, $defs need at least the 2019 engine.
    // - When $schema is explicit, use the matching engine or fall back.
    let engine: typeof ajv
    if (
      $schema === 'https://json-schema.org/draft/2020-12/schema' ||
      usesNewerKeywords && 'prefixItems' in record
    ) {
      engine = ajv2020
    } else if (
      $schema === 'https://json-schema.org/draft/2019-09/schema' ||
      usesNewerKeywords
    ) {
      engine = ajv2019
    } else {
      engine = ajv
    }

    // Strip $schema when compiling with a non-matching engine so AJV doesn't
    // try to resolve the meta-schema as a ref (which would fail).
    if (engine !== ajv && '$schema' in record) {
      const stripped = { ...schema }
      delete (stripped as Record<string, unknown>)['$schema']
      validator = engine.compile(stripped)
    } else {
      validator = engine.compile(schema)
    }
    compiledValidatorCache.set(schema, validator)
  }
  return validator
}

export const MCPTool = buildTool({
  isMcp: true,
  // Overridden in mcpClient.ts with the real MCP tool name + args
  isOpenWorld() {
    return false
  },
  // Overridden in mcpClient.ts
  name: 'mcp',
  maxResultSizeChars: 100_000,
  // Overridden in mcpClient.ts
  async description() {
    return DESCRIPTION
  },
  // Overridden in mcpClient.ts
  async prompt() {
    return PROMPT
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  // Overridden in mcpClient.ts
  async call() {
    return {
      data: '',
    }
  },
  async checkPermissions(): Promise<PermissionResult> {
    return {
      behavior: 'passthrough',
      message: 'MCPTool requires permission.',
    }
  },
  async validateInput(input, context): Promise<ValidationResult> {
    if (this.inputJSONSchema) {
      try {
        const validate = getCompiledValidator(this.inputJSONSchema)
        if (!validate(input)) {
          return {
            result: false,
            message: ajv.errorsText(validate.errors),
            errorCode: 400,
          }
        }
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error)
        return {
          result: false,
          message: `Failed to compile JSON schema for validation: ${errMsg}`,
          errorCode: 500,
        }
      }
    }
    return { result: true }
  },
  renderToolUseMessage,
  // Overridden in mcpClient.ts
  userFacingName: () => 'mcp',
  renderToolUseProgressMessage,
  renderToolResultMessage,
  isResultTruncated(output: Output): boolean {
    if (typeof output === 'string') {
      return isOutputLineTruncated(output)
    }
    // Array of content blocks — check if any text block exceeds the display limit
    if (Array.isArray(output)) {
      return output.some(
        block =>
          block != null &&
          block.type === 'text' &&
          typeof block.text === 'string' &&
          isOutputLineTruncated(block.text),
      )
    }
    return false
  },
  mapToolResultToToolResultBlockParam(content, toolUseID) {
    // Defensive guard: if content is undefined/null (shouldn't happen after
    // the abort path fix in client.ts), return a clear indicator rather than
    // sending undefined to the API which would cause an error.
    if (content === undefined || content === null) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: '[No content returned from MCP tool]',
      }
    }
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      // MCP content blocks are loosely typed ({ type: string }); the actual
      // values come off the MCP wire as SDK-shaped blocks, so cast at the
      // API boundary.
      content: content as ToolResultBlockParam['content'],
    }
  },
} satisfies ToolDef<InputSchema, Output>)

