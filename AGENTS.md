`# AGENTS.md

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" -> "Write tests for invalid inputs, then make them pass"
- "Fix the bug" -> "Write a test that reproduces it, then make it pass"
- "Refactor X" -> "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
\`\`\`
1. [Step] -> verify: [check]
2. [Step] -> verify: [check]
3. [Step] -> verify: [check]
\`\`\`

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

check and conform and verify and then tests , proceed and continue

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.

---

## Repo Notes

### Test suite

`bun run test` runs ~10.8k tests in a single long-lived process and, on a
16 GB container, accumulates enough memory to OOM-restart the machine. Run it
as bounded chunks in separate processes instead:

```bash
i=0; for f in $(find src -name '*.test.ts' -o -name '*.test.tsx' | sort); do
  bun test --feature=UNATTENDED_RETRY --max-concurrency=1 "$f"   # or shard by dir
done
```

A chunk that spawns the CLI can hang indefinitely; wrap each chunk in
`timeout`. There are ~380 pre-existing failures on the `e4a97aa` baseline
(unrelated areas: Gemini store field, openaiShim SSE timeout, Swarm polling,
`usage` command metadata, autoCompact circuit breaker). Compare failure sets
against a baseline worktree rather than expecting a green suite.

### `feature()` flags at dev runtime

`import { feature } from 'bun:bundle'` resolves to `false` for every flag
outside a real build. `scripts/build.ts` papers over this by transforming
`feature('FLAG')` calls into boolean literals at bundle time, so a dev-runtime
smoke test that needs a flag on must replicate that plugin (replace the
`bun:bundle` import and the `feature(...)` call) via `bun --preload`.
Note: a dev-time `onLoad` hook must return `{ contents, loader }`, not `null`.

### Config persistence

Project config lives in `~/.gakrcli.json` under `projects[<abs path>]`, not at
the top level. `setMcpServerEnabled` writes there and survives process restarts.

### Porting from the openclaude reference

`references/openclaude` is a gitignored clone of upstream (Twigpine/openclaude).
GakrCLI forked from an older revision, so shared files drift for two reasons:

- **Branding** — `GAKR_*`/`gakrcli` vs `CLAUDE_*`/`openclaude`/`claude`. Ignore
  these when comparing; they are intentional.
- **Features upstream added after the fork** — the interesting work.

To find real gaps, diff a file against its upstream twin and filter out
env-var/name renames, e.g. `diff <f> references/openclaude/<f>`. A handful of
files differ by hundreds of lines for branding alone (`utils/messages.ts`,
`cli/bgRegistry.ts`, provider/profile UIs) — read those diffs rather than
counting lines. Note upstream keeps GakrCLI-only behavior out of shared files,
so "only in GakrCLI" code is expected and must be preserved when porting.

## GakrCLI-in-Chrome: terminal vs legacy agent server

The Chrome side panel is a **terminal**, not a chat UI. The data path is:

```
side panel (xterm.js) ──HTTP discovery + WebSocket──> gakrcli --chrome-extension
        (terminalBackend: PTY mgmt, ws, sessions)  ──node-pty──> gakrcli --chrome
```

- `gakrcli --chrome-extension` → `runTerminalBackend` (`src/utils/gakrcliInChrome/terminalBackend/`).
  Discovery on `127.0.0.1:64201-64210` (`GET /discover`, origin-gated), WebSocket on `/terminal`,
  token-authenticated. Port file: `~/.gakrcli/chrome/terminal-backend/port.json` (informational only;
  the extension discovers over HTTP, it cannot read files).
- `gakrcli --chrome` is the real Ink TUI the PTY spawns; it wires the in-process Chrome MCP server
  (`createChromeMcpServer()` in `src/services/mcp/client.ts`).
- Browser tool calls: extension background `handleCallTool` ← native host socket
  (`chromeNativeHost.ts`) ← `chromeNativeHostClient.callExtensionTool` ← `mcpServer.ts`.
  This is the **protected** MCP/native-host path; do not break it.

The **legacy agent server** (`src/utils/gakrcliInChrome/agentServer/*`, `panelAgent/*`) and the
extension's `AgentChat` UI and floating Quick Panel AI chat were the pre-terminal chat
architecture. They have been removed: `--chrome-extension` runs `runTerminalBackend`, and
`chromeNativeHost.ts` + `preflight.ts` read the terminal backend's discovery file
(`readDiscoveryPort`) instead of the old agent-server port file.

The **Web Editor** (in-page visual editing: `entrypoints/web-editor-v2*`, `inject-scripts/web-editor.js`,
`inject-scripts/props-agent.js`, `common/web-editor-types.ts`, `entrypoints/background/web-editor/*`)
and the **element-marker management** feature (`entrypoints/background/element-marker/index.ts`,
`inject-scripts/element-marker.js`, `ElementMarkerManagement.vue`, the `ELEMENT_MARKER_*` message
types, the `toggle_web_editor` command) have been removed. See
`docs/gakrcli-in-chrome/delete.md`.

Two couplings to **kept** features remain and are **protected**:

- `chrome_request_element_selection` (MCP tool) renders in the Quick Panel shadow host
  (`shared/quick-panel/ui`) and its panel controller (`shared/element-picker/`); both import the
  shared `Disposer` from `utils/disposables`.
- `chrome_read_page` (MCP tool) reads user markers via the retained read-only path
  `entrypoints/background/element-marker/element-marker-storage` (`listMarkersForUrl`).

Do not delete `shared/quick-panel/ui`, `shared/element-picker`, `utils/disposables`, or the
element-marker read path without replacing those couplings first.

## Built-in registries

Adding a feature follows a `register*` + Map pattern, one registry per surface:

- Slash commands: `src/commands.ts`
- Tools: `src/tools.ts`
- Skills: `src/skills/bundledSkills.ts` (`registerBundledSkill`), wired in `src/skills/bundled/index.ts`
- Plugins: `src/plugins/builtinPlugins.ts` (`registerBuiltinPlugin`), wired in `src/plugins/bundled/index.ts`
- MCP servers: `src/services/mcp/builtinMcpServers.ts` (`registerBuiltinMcpServer`), wired in `src/services/mcp/bundled/index.ts`

To add a built-in MCP server, create `src/services/mcp/bundled/<name>.ts` exporting a
`register<Name>McpServer()` helper and call it from `initBuiltinMcpServers()`. No edits to
`services/mcp/config.ts` or `main.tsx` are needed — enumeration, the reserved-name guard, and
default-disabled semantics are all registry-driven.

Registration happens lazily on first read (`ensureBuiltinMcpServersRegistered`) as well as
explicitly via `initBuiltinMcpServers()` at startup. This matters because the reserved-name check
in `main.tsx` runs BEFORE the startup block, and entrypoints other than `main.tsx` (print/headless,
standalone MCP mode, sub-agent runs) read the MCP config layer without running startup at all.

Note: `normalizeNameForMCP` replaces invalid characters with underscores but does NOT lowercase —
built-in name matching is case-sensitive.

## Test isolation (bun `mock.module`)

`bun test` shares one process across files, so `mock.module(path, factory)` leaks into every
test that runs afterwards unless the factory spreads the real module. Two rules:

- Never return a partial stub from `mock.module` for a module other tests import transitively.
  Capture the real exports at file top with a cache-busting import and spread them:
  `const realFoo = { ...await import('../foo.js?real=' + nonce) }`, then
  `mock.module('../foo.js', () => ({ ...realFoo, onlyThingToOverride: ... }))`.
  Static `import * as realFoo` is NOT enough — it resolves to the same (already mocked) module
  instance, so `afterEach` restore re-installs the stub.
- `mock.restore()` alone does not undo a `mock.module` for a file that has since been imported
  by a later test.

Known pollution sources (fixed): `src/commands/init.test.ts` (stubbed `projectOnboardingState.js`
without `getSteps`, breaking `AutofixProgress` and others), and
`src/commands/replay/replay.test.tsx` (leaked a `sessionStorage.js` stub that broke `/sessions`
in bulk runs). Use `bun test <fileA> <fileB>` to reproduce cross-file pollution; a suite that
passes alone but fails in `bun test src/commands/` is almost always this.


## Upstream reference repo (openclaude)

The upstream project this repo ports from is cloned at `references/openclaude`
(`https://github.com/Twigpine/openclaude`, branch `main`). It is excluded from
tests and typecheck via `--path-ignore-patterns="references/**"`.

The two repos share **no git history** (different roots), so do not use
`git log`/`git diff` across them. Port by comparing files directly after
normalizing branding:

```sh
norm() { sed -e 's/GakrCLI/Claude/g; s/gakrcli/claude/g; s/GAKR_/CLAUDE_/g; \
  s/OpenClaude/Claude/g; s/openclaude/claude/g; s/OPENCLAUDE_/CLAUDE_/g' "$1"; }
diff <(norm src/path/file.ts) <(norm references/openclaude/src/path/file.ts)
```

`OPENCLAUDE_*` is the upstream branding for what this repo calls `GAKR_*`
(e.g. `OPENCLAUDE_CONFIG_DIR` → `GAKR_CONFIG_DIR`); both must be in the
normalization or the diff will show false positives.

### Porting rule: preserve GakrCLI-only features

This repo has intentional divergences that MUST survive any port. Before
"fixing" a diff, confirm the differing lines are not one of these:

- Reasoning **effort** support: `effort`/`setEffort`/`EffortValue` on
  `SDKQueryOptions`/`SDKSessionOptions`, the `effortValue` app-state slice, and
  the `ultracode` exclusion (it is a meta-mode, not an effort level). Present in
  `src/entrypoints/sdk/{query,v2}.ts`, `src/utils/effort.ts`, `src/entrypoints/sdk.d.ts`.
- `runWithSdkContext` / `mapMessageToSDK` SDK-context helpers and the
  `runOutsideSdkContext(() => init())` wrapper form.
- `Tool.test.ts` / `src/__tests__/*` extras, `src/modes`, `src/moreright`,
  `src/assets` directories.
- Branding everywhere (`CLAUDE_*` → `GAKR_*`, `claude` → `gakrcli`,
  `getClaudeConfigHomeDir` → `getGakrCLIConfigHomeDir`).
- `src/cli/bgRegistry.ts` is a simpler registry than upstream's. It identifies
  a launch by PID plus `processMarker`, and has no `terminalFactGeneration`
  field, no terminal-fact publish-claim/adopt machinery, and no
  `commitPublishHookForTesting` hooks. Port behavior, not those internals: when
  an upstream commit's tests drive claim races or generation bookkeeping, adapt
  them to marker-based identity or skip them with a comment. The no-hard-link
  publish fallback (`commitPublishFile`/`commitPublishFileSync`) *is* ported.

Hard constraint: openclaude does **not** unify `/usage`, `/cost`, `/stats`.
Keep them separate in this repo too; do not merge their implementations.

### Porting rule: verify with the real test script

`bun test` without `--path-ignore-patterns="references/**"` will also run the
reference repo's tests (it has no root ignore), producing confusing
cross-repo failures. Always mirror the `test` script's ignore flags, or pass
the flags explicitly. Also note `tests/sdk/package-consumer-types.test.ts` and
`stub-leak-detect.test.ts` require a build artifact and fail on a clean
checkout — that is pre-existing, not a regression.

### Test gotcha: sanitized-env failures in sandboxes

`execFileNoThrowWithCwd` calls `sanitizeEnvironment()`, which rejects values
containing newlines. A sandbox shell that exports a multi-line `PS1` or
`PROMPT_COMMAND` therefore makes every child process return
`{ code: 1, stdout: '' }` — tests that shell out fail with no useful message and
look like logic bugs. Clear the variables before running tests:

```bash
env -u PS1 -u PROMPT_COMMAND bun test --path-ignore-patterns="references/**"
```

### Known interaction: mock.module leaks between test files

Bun's `mock.module` is process-wide and `afterAll` restoration in one file
overwrites another file's mocks. Two symptoms, both pre-existing and unrelated
to any single change:

- `src/services/mcp/auth.refreshLock.test.ts` + `src/entrypoints/sdk/mcpNeedsAuth.test.ts`
  in one process → the two `THE HOST FLOW ...` XAA tests time out at 30s. Each
  file alone is green (64 and 143 tests).
- `src/services/mcp/channelNotification.test.ts` + `src/entrypoints/sdk/v2.sessionEnvTurn.test.ts`
  → the `OAuth identity follows scoped and ambient environments` cases fail with
  `fake-ci-token` instead of the expected token.

Run these files in separate processes (or separate shards), and do not read
these failures as regressions.

## Computer use (MCP server)

- The server is `src/services/mcp/computerUse/` (tools, gates, dispatch, artifacts,
  pixel compare); the host adapter and per-platform drivers are in
  `src/utils/computerUse/`. Both are inside `src/` so the Bun-globals guard
  (`__tests__/noDirectBunGlobals.test.ts`) covers them.
- Linux runtime deps: `xdotool`, `scrot`, ImageMagick `convert`, `xrandr`, `xclip`,
  `wmctrl`. Missing tools must surface as tool errors, never as empty images.
- Verify against a real X server, not mocks: `Xvfb :99 -screen 0 1280x800x24`,
  `DISPLAY=:99 xterm`, then drive `node dist/cli.mjs --computer-use-mcp` over
  JSON-RPC on stdio (`initialize` → `tools/list` → `tools/call`). The approval
  gate needs `request_access {apps:["xterm"]}` first; on Xvfb there is no window
  manager, so frontmost identity falls back to the pointer.
- Two identity namespaces must stay in sync: `listInstalled()` reports `.desktop`
  basenames (`debian-xterm`), `getFrontmostApp()` must report the same, not the
  exe path.
- Design notes and the comparison with reference implementations live in
  `references/COMPUTER_USE_REPORT.md` (gitignored, along with the clones). Round 5 adds
  `references/CROSS_PLATFORM_VERIFICATION.md` (24 tools × 3 platforms, every cell labelled
  LIVE / CI / SOURCE) and `references/COMPUTER_USE_SECURITY_AUDIT.md` (gate inventory and open
  findings), and `references/WINDOWS_MACOS_TEST_PLAN.md` (the per-tool Windows/macOS checklist and
  debug toolkit). Keep the labels honest: nothing is LIVE on Windows or macOS until the smoke has a
  green run *and* the checklist has been walked there.
- Latency: every mutating tool pays one post-action capture + diff (~200 ms on
  Xvfb), so per-action tooling costs show up twice. Measure with a JSON-RPC
  harness that times `tools/call`; the platform methods
  (`loadPlatform().input.click`, `screenshot.captureScreenScoped`) are where the
  fixed costs live. `xdotool click` must pass `--delay` — its 100 ms default was
  the single largest cost in the surface.
- The cross-platform executor (`executorCrossPlatform.ts`) is the Linux/Windows
  counterpart of the macOS `executor.ts`. When adding behaviour, check the macOS
  implementation first: `viaClipboard`, `holdKey` release-on-error and the
  clipboard save/restore already existed there and were missing on Linux/Windows.
- Windows clipboard goes through the persistent Python bridge
  (`clipboard_read`/`clipboard_write` in `win32/bridge.py`), not PowerShell —
  a cold PowerShell start is ~1 s and the clipboard guard runs on every
  click-tier action.
- **Scroll sign is the classic cross-platform trap here.** The tool layer maps
  `scroll_direction: 'down'` to a *positive* dy. Linux agrees (positive → wheel
  button 5 = down); CoreGraphics and Win32 do not (positive wheel delta = up).
  Any new backend must negate at its boundary. Pinned by
  `__tests__/scrollSign.test.ts`, which asserts the generated script/delta rather
  than mocking the platform.
- **Never let a platform call fail silently.** `xdotool` reports an unknown
  keysym on stderr *and exits 0*; `Bun.spawnSync` caches `PATH` at process start
  (so a PATH shim in a test will not be found — assert the generated script
  instead, or use a pure builder function). Unknown key names must be an error on
  every platform: Linux parses the stderr, macOS/Windows validate before spawning.
- Verification is two-tier: `bun test src/utils/computerUse` for logic, then
  `node scripts/cu-smoke.mjs` (needs `bun run build` first) for the real tool
  surface — 19 checks that assert results, e.g. `mouse_move` lands within 2 px.
  `node scripts/cu-bench.mjs` produces the latency table. CI:
  `.github/workflows/computer-use.yml` (ubuntu blocking, windows/macos
  non-blocking until a first green run, since those runners cannot grant
  Accessibility/TCC).
- Only Linux is verifiable on this host. Anything touching `platforms/win32.ts`,
  `win32/bridge.py`, `native/input/backends/darwin.ts` or the Swift shim is
  source-reviewed, and must be labelled that way in the docs — do not report it
  as verified.
