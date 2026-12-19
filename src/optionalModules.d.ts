/**
 * Ambient declarations for optional/native packages that are loaded lazily or
 * kept external by the bundled build. These declarations describe only the
 * surface used by this repository so `tsc --noEmit` can typecheck without the
 * optional packages installed.
 */

declare module '@anthropic-ai/gakrcli-agent-sdk' {
  export type PermissionMode =
    | 'default'
    | 'acceptEdits'
    | 'bypassPermissions'
    | 'plan'
}

declare module 'asciichart' {
  export function plot(
    series: number[] | number[][],
    options?: {
      height?: number
      colors?: string[]
      format?: (value: number) => string
    },
  ): string
}

declare module 'plist' {
  export function parse(input: string): Record<string, unknown>
}

declare module 'cacache' {
  export const ls: {
    stream(path: string): AsyncIterable<{ key: string; time: number }>
  }

  export const rm: {
    entry(path: string, key: string): Promise<void>
  }
}

declare module 'url-handler-napi' {
  export function waitForUrlEvent(timeoutMs: number): string | null
}

declare module 'audio-capture-napi' {
  export function isNativeAudioAvailable(): boolean
  export function isNativeRecordingActive(): boolean
  export function startNativeRecording(
    onData: (data: Buffer) => void,
    onEnd: () => void,
  ): boolean
  export function stopNativeRecording(): void
  export function startNativePlayback(
    sampleRate: number,
    channels: number,
  ): boolean
  export function writeNativePlaybackData(data: Buffer): void
  export function stopNativePlayback(): void
  export function isNativePlaying(): boolean
  /** 0 notDetermined · 1 restricted · 2 denied · 3 authorized */
  export function microphoneAuthorizationStatus(): number
}

declare module 'image-processor-napi' {
  type SharpInstance = {
    metadata(): Promise<{ width: number; height: number; format: string }>
    resize(
      width: number,
      height: number,
      options?: { fit?: string; withoutEnlargement?: boolean },
    ): SharpInstance
    jpeg(options?: { quality?: number }): SharpInstance
    png(options?: {
      compressionLevel?: number
      palette?: boolean
      colors?: number
    }): SharpInstance
    webp(options?: { quality?: number }): SharpInstance
    toBuffer(): Promise<Buffer>
  }

  type SharpFunction = (input: Buffer) => SharpInstance
  type ClipboardImage = {
    png: Buffer
    width: number
    height: number
    originalWidth: number
    originalHeight: number
  }

  export const __stub: boolean | undefined
  export const sharp: SharpFunction
  export default sharp

  export function getNativeModule():
    | {
        hasClipboardImage?: () => boolean
        readClipboardImage?: (
          maxWidth: number,
          maxHeight: number,
        ) => ClipboardImage | null
      }
    | undefined
}

declare module '@aws-sdk/client-sts' {
  export class STSClient {
    send(command: GetCallerIdentityCommand): Promise<unknown>
  }

  export class GetCallerIdentityCommand {
    constructor(input?: Record<string, never>)
  }
}

declare module '@aws-sdk/client-bedrock' {
  export type BedrockClientConfig = {
    region?: string
    endpoint?: string
    credentials?: {
      accessKeyId: string
      secretAccessKey: string
      sessionToken?: string
    }
    requestHandler?: unknown
    httpAuthSchemes?: unknown[]
    httpAuthSchemeProvider?: () => unknown[]
  }

  export type InferenceProfileSummary = {
    inferenceProfileId?: string
  }

  export type ListInferenceProfilesCommandOutput = {
    inferenceProfileSummaries?: InferenceProfileSummary[]
    nextToken?: string
  }

  export type GetInferenceProfileCommandOutput = {
    models?: Array<{ modelArn?: string }>
  }

  export class BedrockClient {
    constructor(config?: BedrockClientConfig)
    send(
      command: ListInferenceProfilesCommand,
    ): Promise<ListInferenceProfilesCommandOutput>
    send(
      command: GetInferenceProfileCommand,
    ): Promise<GetInferenceProfileCommandOutput>
  }

  export class ListInferenceProfilesCommand {
    readonly input: { nextToken?: string; typeEquals?: string }
    constructor(input: { nextToken?: string; typeEquals?: string })
  }

  export class GetInferenceProfileCommand {
    readonly input: { inferenceProfileIdentifier: string }
    constructor(input: { inferenceProfileIdentifier: string })
  }
}

declare module '@anthropic-ai/mcpb' {
  export type McpbUserConfigurationOption = {
    type: 'string' | 'number' | 'boolean' | 'file' | 'directory' | string
    title?: string
    required?: boolean
    multiple?: boolean
    min?: number
    max?: number
    sensitive?: boolean
  }

  export type McpbManifest = {
    name: string
    version?: string
    author: { name: string }
    server?: unknown
    user_config?: Record<string, McpbUserConfigurationOption>
  }

  export const McpbManifestSchema: {
    safeParse(input: unknown):
      | { success: true; data: McpbManifest }
      | {
          success: false
          error: {
            flatten(): {
              fieldErrors: Record<string, string[] | undefined>
              formErrors?: string[]
            }
          }
        }
  }

  export function getMcpConfigForManifest(input: {
    manifest: McpbManifest
    extensionPath: string
    systemDirs: unknown
    userConfig: Record<string, string | number | boolean | string[]>
    pathSeparator: string
  }): Promise<unknown>
}
