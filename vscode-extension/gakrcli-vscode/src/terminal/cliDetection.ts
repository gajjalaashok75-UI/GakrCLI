import { resolveExecutable } from './cliLaunch';
import { parseCliCommand } from '../settings/cliExecutable';
import type { CliInfo } from './protocol';

export const INSTALL_COMMAND = 'npm install -g @gakr-gakr/gakrcli';

export interface ExecResult {
  stdout: string;
  stderr: string;
}

/** Runs a command; injectable so detection can be tested without spawning. */
export type ExecFn = (
  command: string,
  args: string[],
  options: { timeout: number; env?: NodeJS.ProcessEnv },
) => Promise<ExecResult>;

export interface DetectCliOptions {
  /** Configured executable or wrapper command. */
  executable: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  exists?: (candidate: string) => boolean;
  exec: ExecFn;
  timeoutMs?: number;
}

/** Strips ANSI escapes; the CLI colours its version output. */
function stripAnsi(value: string): string {
  // eslint-disable-next-line no-control-regex -- ESC is the sequence being stripped
  return value.replace(/\u001B\[[0-9;]*[A-Za-z]/g, '');
}

/**
 * Pulls a version out of `--version` output.
 *
 * Accepts `1.2.3`, `v1.2.3` and `1.2.3 (GakrCLI)` because the binary has used
 * all three shapes; the first dotted triple wins.
 */
export function parseVersion(output: string): string | null {
  // `\bv?` so a leading `v` prefix is consumed rather than blocking the
  // match: there is no word boundary between `v` and the first digit.
  const match = stripAnsi(output).match(/\bv?(\d+\.\d+\.\d+(?:[-+][\w.]+)?)\b/);
  return match ? match[1] : null;
}

function classifyFailure(error: unknown): CliInfo {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: string | number } | null)?.code;
  const text = `${code ?? ''} ${message}`.toLowerCase();

  if (text.includes('eacces') || text.includes('eperm') || text.includes('permission')) {
    return {
      executable: null,
      version: null,
      problem: 'permission',
      detail: 'Permission denied while running the CLI. Check the file permissions or your global npm prefix.',
    };
  }
  if (text.includes('enoent') || text.includes('not found')) {
    return {
      executable: null,
      version: null,
      problem: 'missing',
      detail: message,
    };
  }
  return { executable: null, version: null, problem: 'missing', detail: message };
}

/**
 * Resolves the CLI and reads its version.
 *
 * Reuses `resolveExecutable` so Windows `.cmd` shims and quoted paths behave
 * exactly as they do when launching the terminal.
 */
export async function detectCli(options: DetectCliOptions): Promise<CliInfo> {
  const {
    executable,
    env = process.env,
    platform = process.platform,
    exists,
    exec,
    // The CLI is a Node program behind an npm shim; on a cold start it takes
    // ~7s just to answer `--version`, so a tight timeout reports a false
    // "unavailable" while the CLI is perfectly fine.
    timeoutMs = 30000,
  } = options;

  // A wrapper may be a full command (`node /path/cli.mjs`); only its
  // executable has to exist on disk.
  const { executable: command, args: leadingArgs } = parseCliCommand(executable);
  const resolved = resolveExecutable(command, { env, platform, exists });
  if (!resolved) {
    return {
      executable: null,
      version: null,
      problem: 'missing',
      detail: `${command} was not found on PATH.`,
    };
  }

  try {
    const result = await exec(resolved, [...leadingArgs, '--version'], {
      timeout: timeoutMs,
      env,
    });
    const version = parseVersion(`${result.stdout}\n${result.stderr}`);
    if (!version) {
      return {
        executable: resolved,
        version: null,
        problem: 'invalid-path',
        detail: `The CLI ran but did not report a version: ${result.stdout.trim() || result.stderr.trim()}`,
      };
    }
    return { executable: resolved, version };
  } catch (error) {
    const failure = classifyFailure(error);
    return { ...failure, executable: resolved };
  }
}

/** Explains how to install npm when the CLI is missing. */
export function npmGuidance(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32'
    ? 'Install Node.js from https://nodejs.org/ (it includes npm), then reopen VS Code.'
    : 'Install Node.js from https://nodejs.org/ or your package manager, then reopen VS Code.';
}
