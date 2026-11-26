# Publishing Guide

## Prerequisites

- [VS Code Extension Manager](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) (`vsce`)
- Publisher account on [VS Code Marketplace](https://marketplace.visualstudio.com/manage)
- Logged in via `vsce` (uses `vsce login <publisher>` or personal access token)

## Quick Start

```bash
# 1. Build
npm run build

# 2. Package (creates .vsix)
npm run package

# 3. Publish to marketplace
npx @vscode/vsce publish
```

## Step-by-Step

### 1. Build

```bash
npm run build
```

This builds both the extension host (`esbuild`) and webview UI (`vite`). Verify the build succeeds without errors.

### 2. Package

```bash
npm run package
```

This runs `npx @vscode/vsce package` and creates `gakrcli-vscode-<version>.vsix`.

**Note**: `node-pty` is the only runtime dependency, and it must be packaged — it is a native module that cannot be bundled by esbuild. Everything else (React, xterm.js, TypeScript) is either bundled into `dist/` or excluded by `.vscodeignore`, so the VSIX stays small.

### 3. Verify the VSIX

```bash
VERSION=$(node -p "require('./package.json').version")

# Check contents
unzip -l "gakrcli-vscode-$VERSION.vsix"

# Install locally to test
code --install-extension "gakrcli-vscode-$VERSION.vsix"
```

### 4. Publish

```bash
# Publish to marketplace
npx @vscode/vsce publish
```

### 5. Create a GitHub Release

```bash
VERSION=$(node -p "require('./package.json').version")

# Create release and upload VSIX
gh release create "v$VERSION" "gakrcli-vscode-$VERSION.vsix" \
  --title "v$VERSION" \
  --notes "Release notes here"
```

## Version Bumping

Run `npm version <x.y.z> --no-git-tag-version` before publishing; it updates `package.json` and `package-lock.json` together, then add a matching entry to `CHANGELOG.md`. Follow [semver](https://semver.org/):

- **Patch** (`1.0.0` → `1.0.1`): Bug fixes
- **Minor** (`1.0.0` → `1.1.0`): New features, backward compatible
- **Major** (`1.0.0` → `2.0.0`): Breaking changes

## CI/CD Publishing

The repository does **not** currently commit a publish workflow, so publishing is manual (steps 1–5 above). If you add one, the usual shape is a `v*` tag trigger that:

1. Builds the extension
2. Packages the `.vsix`
3. Publishes to VS Code Marketplace with a `VSCE_PAT` secret
4. Creates a GitHub Release with the `.vsix` attached

## Troubleshooting

### "Extension not found" after install

Ensure the CLI is installed: `npm install -g @gakr-gakr/gakrcli`. The extension requires the CLI.

### Marketplace publish fails

- Check you're logged in: `vsce verify-pat`
- Verify the publisher name matches `package.json`'s `publisher` field
- Check for marketplace naming conflicts

### "The provided icon image exceeds the maximum allowed file size of 1024 KB"

The marketplace rejects an icon larger than 1 MB, independently of the VSIX size. `resources/gakrcli-logo.png` is kept at 512×512 (~300 KB), which is well inside the limit. To re-derive it from a larger source:

```bash
python -c "from PIL import Image; Image.open('resources/gakrcli-logo.png').resize((512, 512), Image.LANCZOS).save('resources/gakrcli-logo.png', format='PNG', optimize=True)"
```

### VSIX size concerns

The `.vsix` includes the bundled webview (JS + CSS). If size is a concern:
- Enable chunk splitting in `webview/vite.config.ts`
- Tree-shake unused dependencies
- Review `.vscodeignore` for excluded files

## Security Checklist

Before publishing, verify:

- [ ] No hardcoded API keys, tokens, or secrets
- [ ] No credentials in source code
- [ ] `.env` files excluded from packaging (`.vscodeignore`)
- [ ] No local paths or machine-specific configuration
- [ ] All dependencies are from trusted sources
- [ ] `npm audit` shows no critical vulnerabilities
