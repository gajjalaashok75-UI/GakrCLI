import { spawn } from 'child_process'
import { existsSync, readFileSync } from 'fs'
import { mkdir, writeFile } from 'fs/promises'
import { createRequire } from 'module'
import { join } from 'path'
import { runtimeNodeModules, voiceRuntimeRoot } from './paths.js'
import { withModelLock } from './store.js'

/**
 * The ONNX runtime is not part of the base install: it is fetched the first
 * time the user downloads a model, and reused afterwards.
 *
 * `@huggingface/transformers` is the runtime used by the reference
 * implementation. It bundles its own ONNX Runtime bindings and handles
 * per-file model downloads, caching and resume into `env.cacheDir`.
 */
export const RUNTIME_PACKAGE = '@huggingface/transformers'
export const RUNTIME_VERSION = '4.3.2'

const RUNTIME_MARKER = join(
  runtimeNodeModules(),
  RUNTIME_PACKAGE,
  'package.json',
)

/** Installed *and* at the pinned version — an older install is upgraded. */
export function isVoiceRuntimeInstalled(): boolean {
  if (!existsSync(RUNTIME_MARKER)) return false
  try {
    const pkg = JSON.parse(readFileSync(RUNTIME_MARKER, 'utf8')) as {
      version?: string
    }
    return pkg.version === RUNTIME_VERSION
  } catch {
    return false
  }
}

export type RuntimeInstallResult = {
  installed: boolean
  alreadyPresent: boolean
  output?: string
  error?: string
}

function runNpm(args: string[], cwd: string): Promise<RuntimeInstallResult> {
  return new Promise(resolve => {
    const child = spawn(
      process.platform === 'win32' ? 'npm.cmd' : 'npm',
      args,
      { cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' },
    )
    let out = ''
    child.stdout?.on('data', (d: Buffer) => {
      out += d.toString()
    })
    child.stderr?.on('data', (d: Buffer) => {
      out += d.toString()
    })
    child.on('error', err => {
      resolve({ installed: false, alreadyPresent: false, error: err.message })
    })
    child.on('close', code => {
      if (code === 0 && isVoiceRuntimeInstalled()) {
        resolve({ installed: true, alreadyPresent: false, output: out })
      } else {
        resolve({
          installed: false,
          alreadyPresent: false,
          output: out,
          error: `npm exited with code ${code ?? 'null'}`,
        })
      }
    })
  })
}

/**
 * Installs the runtime into ~/.gakrcli/voice-runtime. Safe to call
 * repeatedly; a second call is a no-op once the marker exists.
 */
export async function ensureVoiceRuntime(): Promise<RuntimeInstallResult> {
  if (isVoiceRuntimeInstalled()) {
    return { installed: true, alreadyPresent: true }
  }
  // Two sessions must not run npm against the same prefix.
  return withModelLock('runtime', installVoiceRuntime)
}

async function installVoiceRuntime(): Promise<RuntimeInstallResult> {
  if (isVoiceRuntimeInstalled()) {
    return { installed: true, alreadyPresent: true }
  }
  await mkdir(voiceRuntimeRoot(), { recursive: true })
  await writeFile(
    join(voiceRuntimeRoot(), 'package.json'),
    JSON.stringify(
      {
        name: 'gakrcli-voice-runtime',
        private: true,
        description:
          'On-demand local speech runtime for GakrCLI voice. Managed automatically.',
      },
      null,
      2,
    ),
    'utf8',
  )
  return runNpm(
    [
      'install',
      '--no-audit',
      '--no-fund',
      '--loglevel=error',
      '--prefix',
      voiceRuntimeRoot(),
      `${RUNTIME_PACKAGE}@${RUNTIME_VERSION}`,
    ],
    voiceRuntimeRoot(),
  )
}

let cachedRequire: NodeRequire | null = null

/** Loads the runtime from the managed directory (never from the CLI bundle). */
export function requireVoiceRuntime(): unknown {
  if (!isVoiceRuntimeInstalled()) {
    throw new Error(
      'The local speech runtime is not installed. Download a model from /voice → STT first.',
    )
  }
  cachedRequire ??= createRequire(join(voiceRuntimeRoot(), 'index.cjs'))
  return cachedRequire(RUNTIME_PACKAGE)
}
