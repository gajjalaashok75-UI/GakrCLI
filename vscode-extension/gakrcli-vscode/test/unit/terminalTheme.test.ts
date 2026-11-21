import { describe, expect, it } from 'vitest';
import { isLightTheme, themeFromDocument } from '../../webview/src/terminal/theme';

/** Minimal CSSStyleDeclaration stand-in for the variables we read. */
function styleWith(vars: Record<string, string>): CSSStyleDeclaration {
  return {
    getPropertyValue: (name: string) => vars[name] ?? '',
  } as unknown as CSSStyleDeclaration;
}

describe('themeFromDocument', () => {
  it('uses VS Code terminal colours when present', () => {
    const theme = themeFromDocument(
      styleWith({
        '--vscode-terminal-foreground': '#abcdef',
        '--vscode-terminal-ansiRed': '#ff0000',
        '--vscode-terminal-ansiBrightBlue': '#0000ff',
      }),
      'dark',
    );
    expect(theme.foreground).toBe('#abcdef');
    expect(theme.red).toBe('#ff0000');
    expect(theme.brightBlue).toBe('#0000ff');
  });

  it('falls back to editor foreground and defaults', () => {
    const theme = themeFromDocument(
      styleWith({ '--vscode-editor-foreground': '#123456' }),
      'dark',
    );
    expect(theme.foreground).toBe('#123456');
    expect(theme.red).toBe('#cd3131');
  });

  it('keeps the background transparent so the sidebar shows through', () => {
    expect(themeFromDocument(styleWith({}), 'dark').background).toBe('rgba(0,0,0,0)');
  });

  it('uses a different selection colour per theme kind', () => {
    const dark = themeFromDocument(styleWith({}), 'dark');
    const light = themeFromDocument(styleWith({}), 'light');
    expect(dark.selectionBackground).not.toBe(light.selectionBackground);
  });

  it('prefers an explicit selection colour over the fallback', () => {
    const theme = themeFromDocument(
      styleWith({ '--vscode-terminal-selectionBackground': '#33333380' }),
      'dark',
    );
    expect(theme.selectionBackground).toBe('#33333380');
  });
});

describe('isLightTheme', () => {
  it('detects light and high-contrast-light', () => {
    expect(isLightTheme('vscode-light')).toBe(true);
    expect(isLightTheme('vscode-high-contrast-light')).toBe(true);
  });

  it('treats dark themes as dark', () => {
    expect(isLightTheme('vscode-dark')).toBe(false);
    expect(isLightTheme('vscode-high-contrast')).toBe(false);
  });
});
