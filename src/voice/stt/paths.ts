import { join } from 'path'
import { getGakrCLIConfigHomeDir } from '../../utils/envUtils.js'

/** ~/.gakrcli/voice-models — model artifacts only, never credentials. */
export function voiceModelsRoot(): string {
  return join(getGakrCLIConfigHomeDir(), 'voice-models')
}

export function sttModelsRoot(): string {
  return join(voiceModelsRoot(), 'stt')
}

/**
 * Mirrors the transformers.js FileCache layout: the default `main` revision
 * stores files directly under `<cacheDir>/<repo>/`, while any other revision
 * uses `<cacheDir>/<repo>/<revision>/`. The manifest lives beside the files.
 */
export function modelCacheDir(repo: string, revision: string): string {
  return revision === 'main'
    ? modelRepoDir(repo)
    : join(sttModelsRoot(), repo, revision)
}

/** ~/.gakrcli/voice-models/stt/<org>/<repo> — the unit of deletion. */
export function modelRepoDir(repo: string): string {
  return join(sttModelsRoot(), repo)
}

/** ~/.gakrcli/voice-runtime — on-demand ONNX runtime installation. */
export function voiceRuntimeRoot(): string {
  return join(getGakrCLIConfigHomeDir(), 'voice-runtime')
}

export function runtimeNodeModules(): string {
  return join(voiceRuntimeRoot(), 'node_modules')
}

export function voiceTmpRoot(): string {
  return join(voiceModelsRoot(), '.tmp')
}

export function voiceLocksRoot(): string {
  return join(voiceModelsRoot(), '.locks')
}
