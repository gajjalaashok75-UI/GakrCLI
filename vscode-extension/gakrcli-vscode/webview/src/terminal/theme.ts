/**
 * Maps VS Code theme variables onto an xterm.js colour theme.
 *
 * Reading the computed CSS variables keeps the terminal in step with whatever
 * theme the user has active, including ones installed after this extension.
 */

export interface XtermTheme {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

const FALLBACK = {
  background: '#1e1e1e',
  foreground: '#cccccc',
  cursor: '#ffffff',
};

function readVar(style: CSSStyleDeclaration, name: string): string | undefined {
  const value = style.getPropertyValue(name).trim();
  return value.length > 0 ? value : undefined;
}

/**
 * Builds an xterm theme from the ambient VS Code variables.
 *
 * `background` is left transparent so the sidebar's own background shows
 * through, which keeps the terminal flush with the surrounding chrome.
 */
export function themeFromDocument(
  style: CSSStyleDeclaration = getComputedStyle(document.documentElement),
  kind: 'light' | 'dark' = 'dark',
): XtermTheme {
  const foreground =
    readVar(style, '--vscode-terminal-foreground') ??
    readVar(style, '--vscode-editor-foreground') ??
    FALLBACK.foreground;
  const ansi = (name: string, fallback: string): string =>
    readVar(style, `--vscode-terminal-ansi${name}`) ?? fallback;

  return {
    background: 'rgba(0,0,0,0)',
    foreground,
    cursor:
      readVar(style, '--vscode-terminalCursor-foreground') ??
      readVar(style, '--vscode-editorCursor-foreground') ??
      FALLBACK.cursor,
    cursorAccent:
      readVar(style, '--vscode-terminal-background') ?? FALLBACK.background,
    selectionBackground:
      readVar(style, '--vscode-terminal-selectionBackground') ??
      (kind === 'light'
        ? 'rgba(0,0,0,0.18)'
        : 'rgba(255,255,255,0.25)'),
    black: ansi('Black', '#000000'),
    red: ansi('Red', '#cd3131'),
    green: ansi('Green', '#0dbc79'),
    yellow: ansi('Yellow', '#e5e510'),
    blue: ansi('Blue', '#2472c8'),
    magenta: ansi('Magenta', '#bc3fbc'),
    cyan: ansi('Cyan', '#11a8cd'),
    white: ansi('White', '#e5e5e5'),
    brightBlack: ansi('BrightBlack', '#666666'),
    brightRed: ansi('BrightRed', '#f14c4c'),
    brightGreen: ansi('BrightGreen', '#23d18b'),
    brightYellow: ansi('BrightYellow', '#f5f543'),
    brightBlue: ansi('BrightBlue', '#3b8eea'),
    brightMagenta: ansi('BrightMagenta', '#d670d6'),
    brightCyan: ansi('BrightCyan', '#29b8db'),
    brightWhite: ansi('BrightWhite', '#e5e5e5'),
  };
}

/** True when the active VS Code theme is light. */
export function isLightTheme(
  bodyClass: string = document.body.className,
): boolean {
  return /vscode-light|vscode-high-contrast-light/.test(bodyClass);
}
