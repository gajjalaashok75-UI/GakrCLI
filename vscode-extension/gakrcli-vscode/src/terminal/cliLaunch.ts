import * as path from 'node:path';
import { existsSync } from 'node:fs';

/**
 * Describes how to start the real interactive GakrCLI inside a PTY.
 *
 * The extension host owns the process, so the launcher's self-relaunch is
 * disabled and the heap limit is passed through NODE_OPTIONS instead. Node
 * reads NODE_OPTIONS before the launcher script runs, so the process the
 * extension tracks is the process that serves the TUI: one PID, accurate exit
 * codes, no orphaned wrapper.
 */
export interface CliLaunchSpec {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
}

export interface CliLaunchOptions {
  /** Executable to run, e.g. `gakrcli` from PATH or an absolute path. */
  executable: string;
  /** Value for --max-old-space-size, in MB. */
  heapSizeMb: number;
  /** Directory the CLI starts in. */
  cwd: string;
  /** Extra arguments appended after the executable. */
  extraArgs?: string[];
  platform?: NodeJS.Platform;
  baseEnv?: NodeJS.ProcessEnv;
}

export const DISABLE_HEAP_RELAUNCH_ENV = 'GAKR_DISABLE_HEAP_RELAUNCH';
/** Same variable the launcher reads, so both spawn paths agree on one limit. */
export const HEAP_SIZE_ENV = 'GAKR_NODE_MAX_OLD_SPACE_SIZE_MB';
export const DEFAULT_HEAP_SIZE_MB = 8192;

function hasNodeFlag(nodeOptions: string, flag: string): boolean {
  return nodeOptions
    .split(/\s+/)
    .filter(Boolean)
    .some((token) => token === flag || token.startsWith(`${flag}=`));
}

/**
 * Resolves the heap limit the way the launcher would: an explicit env value
 * wins over the caller's default. The launcher normally applies this itself,
 * but it is disabled here, so the extension has to honour it instead.
 */
export function resolveHeapSizeMb(
  configuredMb: number,
  baseEnv: NodeJS.ProcessEnv = process.env,
): number {
  const fromEnv = Number.parseInt(baseEnv[HEAP_SIZE_ENV] ?? '', 10);
  if (Number.isSafeInteger(fromEnv) && fromEnv > 0) {
    return fromEnv;
  }
  return configuredMb;
}

export function buildCliLaunch(options: CliLaunchOptions): CliLaunchSpec {
  const {
    executable,
    heapSizeMb,
    cwd,
    extraArgs = [],
    platform = process.platform,
    baseEnv = process.env,
  } = options;

  const inheritedNodeOptions = baseEnv.NODE_OPTIONS ?? '';
  const effectiveHeapMb = resolveHeapSizeMb(heapSizeMb, baseEnv);
  const nodeOptions = hasNodeFlag(inheritedNodeOptions, '--max-old-space-size')
    ? inheritedNodeOptions
    : `${inheritedNodeOptions} --max-old-space-size=${effectiveHeapMb}`.trim();

  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    // The launcher skips its synchronous relaunch and the CLI runs in this
    // process directly.
    [DISABLE_HEAP_RELAUNCH_ENV]: '1',
    NODE_OPTIONS: nodeOptions,
    // Keep the launcher's own env contract intact for anything downstream that
    // re-reads it (e.g. /config reporting the active limit).
    [HEAP_SIZE_ENV]: String(effectiveHeapMb),
    // Without this the TUI degrades to a dumb terminal.
    TERM: 'xterm-256color',
    FORCE_COLOR: '3',
  };

  if (platform === 'win32') {
    // .cmd shims are not executables; cmd.exe resolves the shim and forwards
    // the arguments. The path must stay unquoted: node-pty quotes arguments
    // that contain spaces itself, and pre-quoting makes cmd.exe see literal
    // quote characters ("'C:\\...\\gakrcli.CMD" is not recognized). `/s` is
    // avoided for the same reason: it strips the quotes node-pty adds around
    // paths with spaces.
    return {
      file: baseEnv.ComSpec || 'cmd.exe',
      args: ['/c', executable, ...extraArgs],
      env,
      cwd,
    };
  }

  return { file: executable, args: [...extraArgs], env, cwd };
}

/**
 * Builds the `execFile` invocation for a resolved executable.
 *
 * `execFile` cannot start a batch file on Windows: a `.cmd`/`.bat` is not a
 * real executable, so Node throws `spawn EINVAL`. Routing the shim through
 * `cmd.exe /c` fixes that. The path is passed unquoted because `execFile`
 * quotes arguments itself; pre-quoting makes cmd.exe treat the quotes as part
 * of the filename and report the command as not recognized.
 */
export function buildExecFileInvocation(
  command: string,
  args: string[],
  options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {},
): { file: string; args: string[] } {
  const { platform = process.platform, env = process.env } = options;
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(command)) {
    return {
      file: env.ComSpec || 'cmd.exe',
      args: ['/c', command, ...args],
    };
  }
  return { file: command, args: [...args] };
}

/** Working directory for a session, defaulting to the first workspace folder. */
export function resolveSessionCwd(
  workspacePath: string | undefined,
  fallback: string = process.cwd(),
): string {
  return path.resolve(workspacePath ?? fallback);
}

/**
 * Resolves an executable against PATH.
 *
 * node-pty does not throw for a missing binary: it starts a process that exits
 * with code 1, which is indistinguishable from a CLI that failed on its own.
 * Checking first keeps "not installed" separate from "crashed on startup".
 */
export function resolveExecutable(
  executable: string,
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    exists?: (candidate: string) => boolean;
  } = {},
): string | null {
  const {
    platform = process.platform,
    env = process.env,
    exists = existsSync,
  } = options;

  if (executable.includes('/') || executable.includes('\\')) {
    return exists(executable) ? executable : null;
  }

  const pathValue = env.PATH ?? env.Path ?? '';
  const separator = platform === 'win32' ? ';' : ':';
  // Use the target platform's join so a Windows spec built on Linux still
  // produces backslash paths.
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  const extensions =
    platform === 'win32'
      ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
      : [''];

  for (const dir of pathValue.split(separator).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = join(dir, `${executable}${extension}`);
      if (exists(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}
