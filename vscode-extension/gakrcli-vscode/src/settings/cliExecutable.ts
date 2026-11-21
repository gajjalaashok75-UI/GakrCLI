import type * as vscode from 'vscode';

export const DEFAULT_CLI_EXECUTABLE = 'gakrcli';

type ConfigLike = Pick<vscode.WorkspaceConfiguration, 'get'>;

export interface CliExecutableSpec {
  /** The executable to run, without arguments. */
  executable: string;
  /** Arguments that preceded the CLI's own arguments in the setting. */
  args: string[];
}

/**
 * Splits a configured command into its executable and leading arguments.
 *
 * The setting accepts a full command (`node /path/cli.mjs`, `npx gakrcli`), so
 * treating the whole value as a filename would look for a file with spaces in
 * its name and report the CLI as missing.
 */
export function parseCliCommand(command: string): CliExecutableSpec {
  const trimmed = command.trim();
  if (!trimmed) {
    return { executable: DEFAULT_CLI_EXECUTABLE, args: [] };
  }
  const parts = trimmed.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  const unquote = (value: string): string =>
    value.replace(/^(["'])(.*)\1$/, '$2');
  const [executable = DEFAULT_CLI_EXECUTABLE, ...args] = parts.map(unquote);
  return { executable, args };
}

export function resolveCliExecutable(config: ConfigLike): string {
  const wrapper = config.get<string>('gakrcliProcessWrapper', '')?.trim();
  return wrapper || DEFAULT_CLI_EXECUTABLE;
}

/**
 * Terminal-view variant that also returns the wrapper's leading arguments.
 *
 * A PTY has to carry the wrapper's arguments as well as its executable, so the
 * terminal path uses this instead of `resolveCliExecutable`.
 */
export function resolveCliCommand(config: ConfigLike): CliExecutableSpec {
  const wrapper = config.get<string>('gakrcliProcessWrapper', '');
  return parseCliCommand(wrapper ?? '');
}
