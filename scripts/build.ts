/**
 * GakrCLI build script — bundles the TypeScript source into a single
 * distributable JS file using Bun's bundler.
 *
 * Handles:
 * - bun:bundle feature() flags for the open build
 * - MACRO.* globals → inlined version/build-time constants
 * - src/ path aliases
 */

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'fs'
import { createRequire } from 'module'
import { basename, dirname, join, resolve } from 'path'
import { noTelemetryPlugin } from './no-telemetry-plugin'
import { CLI_EXTERNALS, SDK_EXTERNALS } from './externals.js'
import { canonicalStub, collectBundleStubs } from './stubMarkerGuard.js'

const nodeRequire = createRequire(import.meta.url)
const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'))
const version = pkg.version

function cleanDistDirectory() {
  const distDir = resolve('./dist')
  if (basename(distDir) !== 'dist') {
    throw new Error(`Refusing to clean unexpected build output path: ${distDir}`)
  }

  rmSync(distDir, { recursive: true, force: true })
  mkdirSync(distDir, { recursive: true })
}

cleanDistDirectory()

// Feature flags for the open build.
// Most Anthropic-internal features stay off; open-build features can be
// selectively enabled here when their full source exists in the mirror.
const featureFlags: Record<string, boolean> = {
  // ── Disabled: require Anthropic infrastructure or missing source ─────
  VOICE_MODE: true,               // Voice settings UI (local STT)
  PROACTIVE: true,                // Autonomous agent mode (tick-driven agent, 12/12 tests pass)
  KAIROS: true,                  // Persistent assistant/session mode (cloud backend)
  BRIDGE_MODE: true,             // Remote desktop bridge via CCR infrastructure
  DAEMON: true,                  // Background daemon process (stubbed in open build)
  MESSAGING_GATEWAY: true,       // Messaging platform gateway (Telegram, etc.)
  CCR_REMOTE_SETUP: true,        // PATCHED: Enable remote setup command
  AGENT_TRIGGERS: false,          // Scheduled remote agent triggers
  ABLATION_BASELINE: true,        // A/B testing harness for eval experiments
  CONTEXT_COLLAPSE: true,        // Context collapsing optimization
  COMMIT_ATTRIBUTION: true,      // Co-Authored-By metadata in git commits
  HISTORY_SNIP: true,             // Model-callable snip tool for context management
  UDS_INBOX: false,               // Unix Domain Socket inter-session messaging
  AUTOFIX_PR: true,              // /autofix-pr command
  TEMPLATES: false,               // Template jobs (new/list/reply subcommands)
  BG_SESSIONS: true,              // Local detached background sessions
  WEB_BROWSER_TOOL: true,        // Built-in browser navigation/screenshot (panel UI fully implemented)
  CHICAGO_MCP: false,               // Computer-use MCP (pure-TS packages, no native modules needed)
  ACP: false,                     // ACP agent protocol (requires @agentclientprotocol/sdk)
  COWORKER_TYPE_TELEMETRY: true,  // Telemetry for agent/coworker type classification
  AGENT_TRIGGERS_REMOTE: false,   // Remote agent trigger delivery (requires cloud infra)
  KAIROS_BRIEF: false,            // Brief mode toggle (KAIROS sub-feature)
  KAIROS_GITHUB_WEBHOOKS: false,  // GitHub webhook PR subscription (KAIROS sub-feature)
  KAIROS_PUSH_NOTIFICATION: false,// Push notification support (KAIROS sub-feature)
  OVERFLOW_TEST_TOOL: true,       // Overflow testing tool (test-only, not for production)
  TERMINAL_PANEL: false,          // Terminal panel capture tool (IDE integration)
  TORCH: false,                   // Torch command (requires external infra)
  MCP_SKILLS: true,               // Dynamic MCP skill discovery via skill:// resources

  // ── Disabled: internal/experimental/infrastructure features ────────
  AGENT_MEMORY_SNAPSHOT: true,        // Agent memory snapshot (experimental)
  ALLOW_TEST_VERSIONS: true,          // Allow test/alpha version checks
  ANTI_DISTILLATION_CC: true,         // Anti-distillation content checks (Anthropic internal)
  AUTO_THEME: true,                   // Live light/dark switching via OSC 11 polling while theme is 'auto'
  BASH_CLASSIFIER: true,              // Bash command safety classifier
  BREAK_CACHE_COMMAND: true,          // /break-cache command
  BUILDING_GAKR_APPS: false,          // GakrApps build mode (experimental)
  BYOC_ENVIRONMENT_RUNNER: false,     // BYOC environment runner (requires external infra)
  CCR_AUTO_CONNECT: false,            // CCR auto-connect (requires bridge mode)
  CCR_MIRROR: false,                  // CCR mirror mode (requires bridge mode)
  COMPACTION_REMINDERS: true,         // Compaction reminder notifications
  CONNECTOR_TEXT: true,               // Connector text processing
  DIRECT_CONNECT: true,               // Direct connect mode
  DOWNLOAD_USER_SETTINGS: false,      // Download settings from cloud
  FILE_PERSISTENCE: true,             // File persistence (experimental)
  HARD_FAIL: true,                    // Hard fail on tool errors (debug mode)
  HOOK_CHAINS: true,                  // Hook chain execution
  HYBRID_CONTEXT_STRATEGY: false,     // Hybrid context window strategy
  IS_LIBC_GLIBC: false,               // Runtime glibc detection
  IS_LIBC_MUSL: false,                // Runtime musl detection
  KAIROS_DREAM: false,                // KAIROS dream mode sub-feature
  LAN_PIPES: true,                    // LAN pipe IPC (experimental)
  LODESTONE: true,                    // gakrcli-cli:// deep links: OS protocol registration + --handle-uri entry; opt-out via disableDeepLinkRegistration setting
  MCP_RICH_OUTPUT: true,              // MCP rich output formatting
  MEMORY_RETRIEVAL: true,             // Memory recall into system prompt via memory.db FTS5 index (memdir/retrieval.ts)
  MEMORY_SHAPE_TELEMETRY: true,       // Memory shape telemetry
  NATIVE_CLIENT_ATTESTATION: false,   // Client attestation (native)
  NATIVE_CLIPBOARD_IMAGE: false,      // Native clipboard image support
  NEW_INIT: true,                     // New init flow (experimental)
  PIPE_IPC: true,                     // Pipe IPC mechanism
  POWERSHELL_AUTO_MODE: true,         // PowerShell auto-detection mode
  REACTIVE_COMPACT: true,             // Reactive compaction strategy
  REVIEW_ARTIFACT: false,             // Review artifact feature (gated) — missing bundled/hunter.ts
  RUN_SKILL_GENERATOR: false,         // Skill generator runner
  SELF_HOSTED_RUNNER: false,          // Self-hosted runner (requires external infra)
  SKILL_IMPROVEMENT: true,            // Post-sampling hook that proposes skill file rewrites; opt-in via GAKR_CODE_SKILL_IMPROVEMENT
  SKILL_LEARNING: false,              // Skill learning system
  SLOW_OPERATION_LOGGING: true,       // Slow operation debug logging
  SSH_REMOTE: false,                  // SSH remote sessions (SSH agent infra)
  STREAMLINED_OUTPUT: true,           // Streamlined output mode
  TREE_SITTER_BASH: true,             // AST-based bash command analysis (pure-TS parser, no native dep)
  TREE_SITTER_BASH_SHADOW: false,     // Tree-sitter bash shadow parser
  UNATTENDED_RETRY: true,             // Usage-limit-aware persistent retry for unattended runs; opt-in via GAKR_CODE_UNATTENDED_RETRY or GAKR_CODE_RETRY_WATCHDOG at runtime
  UPLOAD_USER_SETTINGS: false,        // Upload settings to cloud

  // ── Enabled: upstream defaults ──────────────────────────────────────
  COORDINATOR_MODE: true,             // Multi-agent coordinator with worker delegation
  BUILTIN_EXPLORE_PLAN_AGENTS: true,  // Built-in Explore/Plan specialized subagents
  BUDDY: true,                        // Buddy mode for paired programming
  MONITOR_TOOL: true,                 // MCP server monitoring/streaming tool
  TEAMMEM: true,                      // Team memory management
  MESSAGE_ACTIONS: true,              // Message action buttons in the UI

  // ── Enabled: new activations ────────────────────────────────────────
  DUMP_SYSTEM_PROMPT: true,           // --dump-system-prompt CLI flag for debugging
  CACHED_MICROCOMPACT: true,          // Cache-aware tool result truncation optimization
  AWAY_SUMMARY: true,                 // "While you were away" recap after 5min blur
  TRANSCRIPT_CLASSIFIER: true,        // Auto-approval classifier for safe tool uses
  ULTRATHINK: true,                   // Deep thinking mode — type "ultrathink" to boost reasoning
  TOKEN_BUDGET: true,                 // Token budget tracking with usage warnings
  HISTORY_PICKER: true,               // Enhanced interactive prompt history picker
  QUICK_SEARCH: true,                 // Ctrl+G quick search across prompts
  SHOT_STATS: true,                   // Shot distribution stats in session summary
  EXTRACT_MEMORIES: true,             // Auto-extract durable memories from conversations
  FORK_SUBAGENT: true,                // Implicit context-forking when omitting subagent_type
  RESUME_COMPACT_PROMPT: true,        // Prompt to compact on /resume + determinate progress bar
  VERIFICATION_AGENT: true,           // Built-in read-only agent for test/verification
  PROMPT_CACHE_BREAK_DETECTION: true, // Detect & log unexpected prompt cache invalidations
  HOOK_PROMPTS: true,                 // Allow tools to request interactive user prompts
  KAIROS_CHANNELS: true,               // Local MCP channel delivery without assistant-mode cloud pieces
  WORKFLOW_SCRIPTS: true,              // Workflow scripts (.gakrcli/workflows/ YAML/MD)
  EXPERIMENTAL_SKILL_SEARCH: true,     // Trigger-based skill search (DiscoverSkillsTool)
  GOAL: true,                          // Goal tracking tool & command
  POOR: true,                          // 穷鬼模式，跳过 extract_memories/prompt_suggestion 减少消耗
  ULTRAPLAN: true,                     // Ultraplan multi-phase planning system
  EXPERIMENTAL_SEARCH_EXTRA_TOOLS: true,  // Extra tool search in attachment messages (experimental)
  SKIP_DETECTION_WHEN_AUTOUPDATES_DISABLED: true,  // Skip auto-update checks when updates disabled
  REPO_MAP: false,                     // Repomap context in codebase-aware prompts
  LOCAL_MEMORY: false,                 // Local memory recall tool & command
  LOCAL_VAULT: false,                  // Local vault HTTP fetch tool & command
}

// ── Pre-process: replace feature() calls with boolean literals ──────
// Bun v1.3.9+ resolves `import { feature } from 'bun:bundle'` natively
// before plugins can intercept it via onResolve. The bun: namespace is
// handled by Bun's C++ resolver which runs before the JS plugin phase,
// so the previous onResolve/onLoad shim was silently ineffective — ALL
// feature() calls evaluated to false regardless of the featureFlags map.
//
// Fix: transform source as Bun loads each module, stripping the bun:bundle
// import and replacing feature('FLAG') calls with their boolean literal.
// The working tree stays immutable while smoke/build runs.

// Match feature('FLAG') calls, including multi-line: feature(\n  'FLAG',\n)
const featureCallRe = /\bfeature\(\s*['"](\w+)['"][,\s]*\)/gs
const featureImportRe = /import\s*\{[^}]*\bfeature\b[^}]*\}\s*from\s*['"]bun:bundle['"];?\s*\n?/g
const featureFlagTransformedFiles = new Set<string>()

const featureFlagPreprocessPlugin = {
  name: 'feature-flag-preprocess',
  setup(build) {
    build.onLoad({ filter: /\.[cm]?tsx?$/ }, args => {
      const normalizedPath = args.path.replace(/\\/g, '/')
      if (!normalizedPath.includes('/src/')) return null

      const raw = readFileSync(args.path, 'utf-8')
      if (!raw.includes('feature(')) return null

      let contents = raw
      contents = contents.replace(featureImportRe, '')
      contents = contents.replace(featureCallRe, (_match, name) =>
        String((featureFlags as Record<string, boolean>)[name] ?? false),
      )

      if (contents === raw) return null

      featureFlagTransformedFiles.add(args.path)
      return {
        contents,
        loader: args.path.endsWith('.tsx') || args.path.endsWith('.jsx')
          ? 'tsx'
          : 'ts',
      }
    })
  },
}

// ── Production React bundling ────────────────────────────────────────────────
// Bun resolves react/react-reconciler/scheduler to their *development* CJS
// builds, which carry the dev-only warning machinery, `Object.freeze` on every
// element, and the double-invoked-render checks. The shipped CLI never needs
// them, so remap each specifier to the package's production file.
//
// Resolution goes through createRequire().resolve() rather than a hardcoded
// node_modules path on purpose: Bun installs with an *isolated* layout
// (node_modules/.bun/<pkg>@<version>/node_modules/<pkg>) and only symlinks
// direct dependencies into the node_modules root. Probing
// `node_modules/scheduler` therefore yields a false negative — resolve() walks
// the real package graph instead.
const reactPackageDir = dirname(nodeRequire.resolve('react/package.json'))
const reactReconcilerPackageDir = dirname(
  nodeRequire.resolve('react-reconciler/package.json'),
)
// scheduler is a *transitive* dependency (via react-reconciler and react-dom),
// so under Bun's isolated layout it is not resolvable from this script's own
// paths. Resolve it from react-reconciler, which declares it directly; the
// top-level attempt still comes first so an npm/pnpm hoisted install keeps
// working unchanged.
const schedulerPackageDir = dirname(
  (() => {
    try {
      return nodeRequire.resolve('scheduler/package.json')
    } catch {
      return createRequire(
        join(reactReconcilerPackageDir, 'package.json'),
      ).resolve('scheduler/package.json')
    }
  })(),
)

const productionReactModules = new Map<string, string>([
  ['react', join(reactPackageDir, 'cjs/react.production.js')],
  [
    'react/jsx-runtime',
    join(reactPackageDir, 'cjs/react-jsx-runtime.production.js'),
  ],
  // NOT react-jsx-dev-runtime.production.js: that file exports
  // `jsxDEV: undefined` on purpose (production code is expected to use the
  // non-dev transform), but Bun transpiles our JSX to jsxDEV() calls, so the
  // real production file would leave every component invoking undefined()
  // and the UI would never render. The shim dispatches to production
  // jsx/jsxs; its own `react/jsx-runtime` import is remapped by this plugin.
  [
    'react/jsx-dev-runtime',
    join(import.meta.dir, 'reactJsxDevRuntimeProductionShim.js'),
  ],
  [
    'react-reconciler',
    join(reactReconcilerPackageDir, 'cjs/react-reconciler.production.js'),
  ],
  [
    'react-reconciler/constants.js',
    join(
      reactReconcilerPackageDir,
      'cjs/react-reconciler-constants.production.js',
    ),
  ],
  ['scheduler', join(schedulerPackageDir, 'cjs/scheduler.production.js')],
])

for (const [specifier, resolvedPath] of productionReactModules) {
  if (!existsSync(resolvedPath)) {
    throw new Error(
      `productionReactPlugin: expected production file for "${specifier}" not found at ${resolvedPath}. ` +
        'The installed React package layout may have changed.',
    )
  }
}

/**
 * Resolve bare `src/...` specifiers to the repo's own `src/` tree.
 *
 * Vendored packages under `node_modules/@gakr/*` are copies of a monorepo where
 * `src/*` was a tsconfig `paths` alias. Bun applies the root tsconfig to project
 * sources but NOT to files under `node_modules`, so those specifiers fail to
 * resolve unless the importer happens to sit at the right relative depth. The
 * depth differs between `vendor/` (pre-install) and `node_modules/` (post-
 * install), so no relative rewrite works for both. Anchor to the project root.
 */
/**
 * `audio-capture-napi` is not an npm dependency: the native addons and their
 * ESM loader are vendored under vendor/. Map the bare specifier to the loader
 * so the bundle keeps resolving binaries from dist/vendor/audio-capture/.
 */
const audioCaptureVendorPlugin = {
  name: 'audio-capture-vendor',
  setup(build: Bun.PluginBuilder) {
    build.onResolve({ filter: /^audio-capture-napi$/ }, () => ({
      path: resolve(__dirname, '../vendor/audio-capture-src/index.ts'),
    }))
  },
}

const srcAliasPlugin = {
  name: 'src-alias',
  setup(build: Bun.PluginBuilder) {
    build.onResolve({ filter: /^src\// }, args => {
      const base = resolve(__dirname, '..', args.path)
      const candidates = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        base.replace(/\.js$/, '.ts'),
        base.replace(/\.js$/, '.tsx'),
        join(base, 'index.ts'),
        join(base, 'index.tsx'),
      ]
      const hit = candidates.find(c => existsSync(c))
      return hit ? { path: hit } : null
    })
  },
}

const productionReactPlugin = {
  name: 'production-react-bundle',
  setup(build: Bun.PluginBuilder) {
    build.onResolve(
      {
        filter:
          /^(react|react\/jsx-runtime|react\/jsx-dev-runtime|react-reconciler|react-reconciler\/constants\.js|scheduler)$/,
      },
      args => {
        const path = productionReactModules.get(args.path)
        return path ? { path } : null
      },
    )
  },
}

let result: Awaited<ReturnType<typeof Bun.build>> | undefined
let sdkResult: Awaited<ReturnType<typeof Bun.build>> | undefined

try {

result = await Bun.build({
  entrypoints: ['./src/entrypoints/cli.tsx'],
  outdir: './dist',
  target: 'node',
  format: 'esm',
  splitting: false,
  sourcemap: 'external',
  minify: false,
  naming: 'cli.mjs',
  define: {
    // MACRO.* build-time constants
    // Keep the internal compatibility version high enough to pass
    // first-party minimum-version guards, but expose the real package
    // version separately in GakrCLI branding.
    'MACRO.VERSION': JSON.stringify('99.0.0'),
    'MACRO.DISPLAY_VERSION': JSON.stringify(version),
    'MACRO.BUILD_TIME': JSON.stringify(new Date().toISOString()),
    'MACRO.ISSUES_EXPLAINER':
      JSON.stringify('report the issue at https://github.com/gajjalaashok75-UI/gakrcli/issues'),
    'MACRO.FEEDBACK_CHANNEL':
      JSON.stringify('https://github.com/gajjalaashok75-UI/gakrcli/issues'),
    'MACRO.PACKAGE_URL': JSON.stringify('@gakr-gakr/gakrcli'),
    'MACRO.NATIVE_PACKAGE_URL': 'undefined',
    'MACRO.VERSION_CHANGELOG': 'undefined',
  },
  plugins: [
    noTelemetryPlugin,
    featureFlagPreprocessPlugin,
    productionReactPlugin,
    srcAliasPlugin,
    audioCaptureVendorPlugin,
    {
      name: 'bun-bundle-shim',
      setup(build) {
        // All internal feature stub modules (daemon, template jobs, environment
        // runner, self-hosted runner) now exist locally with full implementations
        // or reference-matching no-op stubs. No build-time stubs needed.
        // react/compiler-runtime is shipped natively by React 19.2.4+.
        // Resolve native addon and missing snapshot imports to stubs
        for (const mod of [
          'image-processor-napi',
          'modifiers-napi',
          'url-handler-napi',
          'color-diff-napi',
          'asciichart',
          'plist',
          'cacache',
          'fuse',
          'vscode-jsonrpc/node.js',
        ]) {
          build.onResolve({ filter: new RegExp(`^${mod}$`) }, () => ({
            path: mod,
            namespace: 'native-stub',
          }))
        }
        build.onLoad(
          { filter: /.*/, namespace: 'native-stub' },
          () => ({
            // Comprehensive stub that handles any named export via Proxy
            contents: `
const noop = () => null;
const noopClass = class {};
const handler = {
  get(_, prop) {
    if (prop === '__esModule') return true;
    if (prop === 'default') return new Proxy({}, handler);
    if (prop === 'SandboxRuntimeConfigSchema') return { parse: () => ({}) };
    return noop;
  }
};
const stub = new Proxy(noop, handler);
export default stub;
export const __stub = true;
// Named exports for all known imports
export const SandboxViolationStore = null;
export const SandboxManager = new Proxy({}, { get: () => noop });
export const SandboxRuntimeConfigSchema = { parse: () => ({}) };
export const getMcpConfigForManifest = noop;
export const ColorDiff = null;
export const ColorFile = null;
export const getSyntaxTheme = noop;
export const plot = noop;
export const createMessageConnection = noop;
export const StreamMessageReader = noop;
export const StreamMessageWriter = noop;
export const Trace = noop;
`,
            loader: 'js',
          }),
        )

        // Resolve .md and .txt file imports to empty string stubs
        build.onResolve({ filter: /\.(md|txt)$/ }, (args) => ({
          path: args.path,
          namespace: 'text-stub',
        }))
        build.onLoad(
          { filter: /.*/, namespace: 'text-stub' },
          () => ({
            contents: `export default '';`,
            loader: 'js',
          }),
        )

        // Pre-scan: find all missing modules that need stubbing
        // (Bun's onResolve corrupts module graph even when returning null,
        //  so we use exact-match resolvers instead of catch-all patterns)
        const fs = require('fs')
        const pathMod = require('path')
        const srcDir = pathMod.resolve(__dirname, '..', 'src')
        const missingModules = new Set<string>()
        // Relative missing imports keyed by specifier + importer so identical
        // specifiers in different folders do not stub the wrong module.
        const missingRelativeImports = new Map<
          string,
          Array<{ importerPath: string; stubPath: string }>
        >()
        const missingModuleExports = new Map<string, Set<string>>()

        // Known missing external packages
        for (const pkg of [
          '@smithy/node-http-handler',
          '@smithy/core',
          '@aws-sdk/credential-provider-node',
          '@mendable/firecrawl-js',
        ]) {
          missingModules.add(pkg)
        }

        // Scan source to find imports that can't resolve
        function scanForMissingImports() {
          function checkAndRegister(
            specifier: string,
            importerFile: string,
            namedPart: string,
          ) {
            const fileDir = pathMod.dirname(importerFile)
            const names = namedPart.split(',')
              .map((s: string) => s.trim().replace(/^type\s+/, ''))
              .filter((s: string) => s && !s.startsWith('type '))

            let stubKey: string | undefined

            // Check src/tasks/ non-relative imports
            if (specifier.startsWith('src/tasks/')) {
              const resolved = pathMod.resolve(__dirname, '..', specifier)
              const candidates = [
                resolved,
                `${resolved}.ts`, `${resolved}.tsx`,
                resolved.replace(/\.js$/, '.ts'), resolved.replace(/\.js$/, '.tsx'),
                pathMod.join(resolved, 'index.ts'), pathMod.join(resolved, 'index.tsx'),
              ]
              if (!candidates.some((c: string) => fs.existsSync(c))) {
                missingModules.add(specifier)
                stubKey = specifier
              }
            }
            // Check relative .js imports
            else if (
              specifier.endsWith('.js') &&
              (specifier.startsWith('./') || specifier.startsWith('../'))
            ) {
              const resolved = pathMod.resolve(fileDir, specifier)
              const tsVariant = resolved.replace(/\.js$/, '.ts')
              const tsxVariant = resolved.replace(/\.js$/, '.tsx')
              if (
                !fs.existsSync(resolved) &&
                !fs.existsSync(tsVariant) &&
                !fs.existsSync(tsxVariant)
              ) {
                const entries = missingRelativeImports.get(specifier) ?? []
                entries.push({
                  importerPath: pathMod.normalize(importerFile),
                  stubPath: tsVariant,
                })
                missingRelativeImports.set(specifier, entries)
                stubKey = tsVariant
              }
            }

            // Track named exports for missing modules
            if (names.length > 0 && stubKey) {
              if (!missingModuleExports.has(stubKey)) {
                missingModuleExports.set(stubKey, new Set())
              }
              for (const n of names) missingModuleExports.get(stubKey)!.add(n)
            }
          }

          function walk(dir: string) {
            for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
              const full = pathMod.join(dir, ent.name)
              if (ent.isDirectory()) { walk(full); continue }
              if (!/\.(ts|tsx)$/.test(ent.name)) continue
              const rawCode: string = fs.readFileSync(full, 'utf-8')

              // Strip comments before scanning for imports/requires.
              // The regex scanner matches require()/import() patterns
              // inside JSDoc comments, causing false-positive missing
              // module detection that breaks the build with noop stubs.
              const code = rawCode
                .replace(/\/\*[\s\S]*?\*\//g, '')  // block comments
                .replace(/\/\/.*$/gm, '')           // line comments

              // Collect static imports: import { X } from '...'
              for (const m of code.matchAll(/import\s+(?:\{([^}]*)\}|(\w+))?\s*(?:,\s*\{([^}]*)\})?\s*from\s+['"](.*?)['"]/g)) {
                checkAndRegister(m[4], full, m[1] || m[3] || '')
              }

              // Collect dynamic requires: require('...') — these are used
              // behind feature() gates and become live when flags are enabled.
              for (const m of code.matchAll(/require\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g)) {
                checkAndRegister(m[1], full, '')
              }

              // Collect dynamic imports: import('...')
              for (const m of code.matchAll(/import\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g)) {
                checkAndRegister(m[1], full, '')
              }
            }
          }
          walk(srcDir)
        }
        scanForMissingImports()

        // Register exact-match resolvers for each missing non-relative module
        for (const mod of missingModules) {
          const escaped = mod.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          build.onResolve({ filter: new RegExp(`^${escaped}$`) }, () => ({
            path: mod,
            namespace: 'missing-module-stub',
          }))
        }

        // Stub missing relative imports only from the file that references them.
        for (const [specifier, entries] of missingRelativeImports) {
          const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          build.onResolve({ filter: new RegExp(`^${escaped}$`) }, (args) => {
            if (!args.importer) return
            const importer = pathMod.normalize(args.importer)
            const match = entries.find(entry => entry.importerPath === importer)
            if (!match) return
            return {
              path: match.stubPath,
              namespace: 'missing-module-stub',
            }
          })
        }

        build.onLoad(
          { filter: /.*/, namespace: 'missing-module-stub' },
          (args) => {
            const names = missingModuleExports.get(args.path) ?? new Set()
            const exports = [...names].map(n => `export const ${n} = noop;`).join('\n')
            // The guard below finds Bun's `// missing-module-stub:<path>`
            // module-boundary comments, which only survive an unminified build.
            // Also emit the marker as a side-effecting string push so the
            // tripwire keeps working if this bundle is ever minified (comments
            // are stripped, but treeshaking and syntax-minify keep the literal).
            const marker = JSON.stringify(`missing-module-stub:${args.path}`)
            return {
              contents: `
const noop = () => null;
;(globalThis.__gakrcliStubMarkers ??= []).push(${marker});
export default noop;
${exports}
`,
              loader: 'js',
            }
          },
        )
      },
    },
  ],
  external: CLI_EXTERNALS,
})

if (!result.success) {
  console.error('Build failed:')
  for (const log of result.logs) {
    console.error(log)
  }
  process.exitCode = 1
} else {
  console.log(`✓ Built GakrCLI v${version} → dist/cli.mjs`)

// Native audio capture addons ship next to the bundle: the wrapper resolves
// them from dist/vendor/audio-capture/<arch>-<platform>/.
cpSync('vendor/audio-capture', 'dist/vendor/audio-capture', { recursive: true })
}

// ── SDK Bundle Build ──────────────────────────────────────────────────────
// SDK is a separate bundle for npm consumption - must NOT bundle React/Ink
console.log('Building SDK bundle...')

sdkResult = await Bun.build({
  entrypoints: ['./src/entrypoints/sdk/index.ts'],
  outdir: './dist',
  target: 'node',
  format: 'esm',
  splitting: false,
  sourcemap: 'external',
  minify: false,
  naming: 'sdk.mjs',
  define: {
    'MACRO.VERSION': JSON.stringify(version),
    'MACRO.DISPLAY_VERSION': JSON.stringify(version),
    'MACRO.BUILD_TIME': JSON.stringify(new Date().toISOString()),
    'MACRO.ISSUES_EXPLAINER':
      JSON.stringify('report the issue at https://github.com/gajjalaashok75-UI/gakrcli/issues'),
    'MACRO.FEEDBACK_CHANNEL':
      JSON.stringify('https://github.com/gajjalaashok75-UI/gakrcli/issues'),
    'MACRO.PACKAGE_URL': JSON.stringify('@gakr-gakr/gakrcli'),
    'MACRO.NATIVE_PACKAGE_URL': 'undefined',
    'MACRO.VERSION_CHANGELOG': 'undefined',
  },
  // External: everything TUI-related + native modules
  external: SDK_EXTERNALS,
  plugins: [
    noTelemetryPlugin,
    featureFlagPreprocessPlugin,
    srcAliasPlugin,
    // Stub missing internal/optional modules (same pattern as CLI build)
    {
      name: 'sdk-missing-stub',
      setup(build) {
        const missingModules = [
          '@anthropic-ai/mcpb',
          '@anthropic-ai/sandbox-runtime',
          'audio-capture-napi',
          'image-processor-napi', 'modifiers-napi', 'url-handler-napi', 'color-diff-napi',
          'asciichart', 'plist', 'cacache', 'fuse',
          'vscode-jsonrpc/node.js',
          '@smithy/node-http-handler',
          '@smithy/core',
          '@aws-sdk/credential-provider-node',
          '@mendable/firecrawl-js',
          'react',
        ]
        for (const mod of missingModules) {
          const escaped = mod.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          build.onResolve({ filter: new RegExp(`^${escaped}$`) }, () => ({
            path: mod,
            namespace: 'sdk-missing-stub',
          }))
        }
        // Stub relative imports to TUI directories
        // Use (\.\.?\/)+ to match multiple ../ prefixes like ../../components/
        build.onResolve({ filter: /^(\.\.?\/)+components\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        build.onResolve({ filter: /^(\.\.?\/)+ink\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        build.onResolve({ filter: /^(\.\.?\/)+commands\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        build.onResolve({ filter: /^(\.\.?\/)+cli\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        // Stub relative imports to state/ directory EXCEPT for store.js and AppStateStore.js
        // which are React-free utilities needed by the SDK for state management.
        build.onResolve({ filter: /^(\.\.?\/)+state\// }, (args) => {
          // Exclude React-free state utilities from stubbing
          const isReactFreeStateModule =
            args.path.endsWith('store.js') ||
            args.path.endsWith('AppStateStore.js') ||
            args.path.endsWith('store.ts') ||
            args.path.endsWith('AppStateStore.ts')
          if (isReactFreeStateModule) {
            return null // Let Bun resolve normally
          }
          return {
            path: args.path,
            namespace: 'sdk-missing-stub',
          }
        })
        build.onResolve({ filter: /^(\.\.?\/)+context\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        // Stub root ink.js barrel imports (../ink.js, ../../ink.js, ./ink.js)
        // These are TUI entry points that import React directly.
        build.onResolve({ filter: /^(\.\.?\/)+ink\.js$/ }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        // Also stub ./ paths used by re-exports in src/ink.ts, src/components/, etc.
        build.onResolve({ filter: /^\.\/components\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        build.onResolve({ filter: /^\.\/ink\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        build.onResolve({ filter: /^\.\/commands\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        build.onResolve({ filter: /^\.\/cli\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        // Stub tool UI.js imports from within src/tools/ subdirectories.
        // Tool UI modules render React/TUI components that are not needed
        // in the SDK (headless) bundle. Only stub when the importer is
        // inside src/tools/ to avoid blind-matching other UI.js files.
        build.onResolve({ filter: /(?:^|\/)UI\.js$/ }, (args) => {
          // Normalize path separators for cross-platform matching
          const importer = (args.importer || '').replace(/\\/g, '/')
          if (importer.includes('src/tools/')) {
            return {
              path: args.path,
              namespace: 'sdk-missing-stub',
            }
          }
          return null
        })

        // Stub src/ alias imports that resolve to TUI directories
        // These are used by require('src/components/...') style imports
        build.onResolve({ filter: /^src\/components\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        build.onResolve({ filter: /^src\/ink\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        // Stub src/ink.js root barrel import (used by some files via 'src/ink.js')
        build.onResolve({ filter: /^src\/ink\.js$/ }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        build.onResolve({ filter: /^src\/commands\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        build.onResolve({ filter: /^src\/cli\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        // src/state/ contains AppState.tsx with React hooks, but store.ts and AppStateStore.ts
        // are React-free utilities needed by the SDK - exclude them from stubbing.
        build.onResolve({ filter: /^src\/state\// }, (args) => {
          // Exclude React-free state utilities from stubbing
          const isReactFreeStateModule =
            args.path.endsWith('store.js') ||
            args.path.endsWith('AppStateStore.js') ||
            args.path.endsWith('store.ts') ||
            args.path.endsWith('AppStateStore.ts')
          if (isReactFreeStateModule) {
            return null // Let Bun resolve normally
          }
          return {
            path: args.path,
            namespace: 'sdk-missing-stub',
          }
        })
        build.onResolve({ filter: /^src\/context\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        // Stub src/keybindings/ — React-dependent keybinding system not needed in SDK
        build.onResolve({ filter: /^src\/keybindings\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        build.onResolve({ filter: /^(\.\.?\/)+keybindings\// }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))
        // Stub react-compiler-runtime — not needed in SDK bundle
        build.onResolve({ filter: /^react-compiler-runtime$/ }, () => ({
          path: 'react-compiler-runtime',
          namespace: 'sdk-missing-stub',
        }))
        // Stub TUI-only React hook files that leak into SDK via tool imports.
        // These are imported transitively through spawnMultiAgent → It2SetupPrompt
        // and through keybinding hooks. The SDK doesn't use TUI features.
        for (const hookPath of [
          'useDoublePress.js', 'useExitOnCtrlCD.js', 'useExitOnCtrlCDWithKeybindings.js',
          'useTerminalSize.js', 'useShortcutDisplay.js',
        ]) {
          const escaped = hookPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          build.onResolve({ filter: new RegExp(`(^|/)${escaped}$`) }, (args) => ({
            path: args.path,
            namespace: 'sdk-missing-stub',
          }))
        }
        // Stub It2SetupPrompt.tsx — TUI component pulled in by spawnMultiAgent
        build.onResolve({ filter: /It2SetupPrompt\.js$/ }, (args) => ({
          path: args.path,
          namespace: 'sdk-missing-stub',
        }))

        // Stub react/jsx-dev-runtime with local no-op — tool .tsx files compile
        // to jsxDEV() calls that are never rendered in SDK headless mode.
        // This eliminates the external react/jsx-dev-runtime import entirely.
        build.onResolve({ filter: /^react\/jsx-dev-runtime$/ }, () => ({
          path: 'react/jsx-dev-runtime',
          namespace: 'sdk-jsx-stub',
        }))
        build.onLoad({ filter: /.*/, namespace: 'sdk-jsx-stub' }, () => ({
          contents: `
// No-op jsxDEV: returns null (SDK never renders JSX)
export function jsxDEV(type, props, key, isStaticChildren, source, self) {
  return null;
}
// No-op Fragment: returns null (never used in SDK rendering)
export const Fragment = null;
`,
          loader: 'js',
        }))

        // Resolve .md and .txt file imports (used by yolo-classifier etc.) to empty string stubs
        build.onResolve({ filter: /\.(md|txt)$/, namespace: 'file' }, (args) => ({
          path: args.path,
          namespace: 'sdk-text-stub',
        }))
        build.onLoad(
          { filter: /.*/, namespace: 'sdk-text-stub' },
          () => ({
            contents: `export default '';`,
            loader: 'js',
          }),
        )

        // Stub require() calls to modules that don't exist on disk.
        // These are feature-gated lazy imports (e.g. cachedMCConfig, VerifyPlanExecutionTool,
        // mcpSkills) that only resolve when the feature flag is enabled at build time.
        // Pre-scan source files for require('...') to non-existent .js paths.
        const sdkRequireScanDir = require('path').resolve(__dirname, '..', 'src')
        const sdkMissingRequires = new Set<string>()
        const sdkPathMod = require('path')
        const sdkFs = require('fs')
        function scanSdkRequireImports() {
          function walkRequireScan(dir: string) {
            for (const ent of sdkFs.readdirSync(dir, { withFileTypes: true })) {
              const full = sdkPathMod.join(dir, ent.name)
              if (ent.isDirectory()) { walkRequireScan(full); continue }
              if (!/\.(ts|tsx)$/.test(ent.name)) continue
              const fileDir = sdkPathMod.dirname(full)
              const rawCode: string = sdkFs.readFileSync(full, 'utf-8')
              // Strip comments
              const code = rawCode
                .replace(/\/\*[\s\S]*?\*\//g, '')
                .replace(/\/\/.*$/gm, '')
              // Collect require('...') calls for relative .js paths
              for (const m of code.matchAll(/require\(\s*['"](\.\.?\/[^'"]+\.js)['"]\s*\)/g)) {
                const specifier = m[1]
                const resolved = sdkPathMod.resolve(fileDir, specifier)
                const tsVariant = resolved.replace(/\.js$/, '.ts')
                if (!sdkFs.existsSync(resolved) && !sdkFs.existsSync(tsVariant)) {
                  sdkMissingRequires.add(specifier)
                }
              }
            }
          }
          walkRequireScan(sdkRequireScanDir)
        }
        scanSdkRequireImports()
        for (const mod of sdkMissingRequires) {
          const escaped = mod.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          build.onResolve({ filter: new RegExp(`^${escaped}$`) }, () => ({
            path: mod,
            namespace: 'sdk-missing-stub',
          }))
        }

        // Pre-scan: find all named imports for each stubbed module so we can
        // generate matching exports dynamically (avoids the whack-a-mole of
        // static export lists that break whenever a new import is added).
        const fs = require('fs')
        const pathMod = require('path')
        const srcDir = pathMod.resolve(__dirname, '..', 'src')
        const sdkStubExports = new Map<string, Set<string>>() // module path → set of imported names

        function scanSdkStubImports() {
          function register(specifier: string, namedPart: string) {
            const rawNames = namedPart.split(',')
              .map((s: string) => s.trim().replace(/^type\s+/, ''))
              .filter((s: string) => s && !s.startsWith('type '))
            if (rawNames.length === 0) return
            if (!sdkStubExports.has(specifier)) sdkStubExports.set(specifier, new Set())
            const names = sdkStubExports.get(specifier)!
            for (const s of rawNames) {
              // Handle "originalName as localName" — export BOTH names
              // because Bun validates the original export name exists
              const asMatch = s.match(/^(\w+)\s+as\s+(\w+)$/)
              if (asMatch) {
                names.add(asMatch[1]) // original name
                names.add(asMatch[2]) // aliased name
              } else {
                names.add(s)
              }
            }
          }
          const isStubbedSpecifier = (s: string) =>
            missingModules.includes(s) ||
            /^(\.\.?\/)+(components|ink|commands|cli|context|state|keybindings)\//.test(s) ||
            /^(\.\.?\/)+ink\.js$/.test(s) ||
            /^src\/(components|ink|commands|cli|state|context|keybindings)\//.test(s) ||
            /^src\/ink\.js$/.test(s) ||
            /(?:^|\/)UI\.js$/.test(s) ||
            s === 'react-compiler-runtime' ||
            /(?:^|\/)It2SetupPrompt\.js$/.test(s) ||
            /(?:^|\/)(useDoublePress|useExitOnCtrlCD|useExitOnCtrlCDWithKeybindings|useTerminalSize|useShortcutDisplay)\.js$/.test(s)
          function walk(dir: string) {
            for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
              const full = pathMod.join(dir, ent.name)
              if (ent.isDirectory()) { walk(full); continue }
              if (!/\.(ts|tsx)$/.test(ent.name)) continue
              const fileDir = pathMod.dirname(full)
              const rawCode: string = fs.readFileSync(full, 'utf-8')
              // Strip comments
              const code = rawCode
                .replace(/\/\*[\s\S]*?\*\//g, '')
                .replace(/\/\/.*$/gm, '')
              // Collect static imports: import { X } from '...'
              for (const m of code.matchAll(/import\s+(?:\{([^}]*)\}|(\w+))?\s*(?:,\s*\{([^}]*)\})?\s*from\s+['"](.*?)['"]/g)) {
                const specifier = m[4]
                if (isStubbedSpecifier(specifier)) {
                  register(specifier, m[1] || m[3] || '')
                }
              }
              // Collect re-exports: export { X, Y } from '...'
              for (const m of code.matchAll(/export\s+\{([^}]*)\}\s*from\s+['"](.*?)['"]/g)) {
                const specifier = m[2]
                if (isStubbedSpecifier(specifier)) {
                  register(specifier, m[1])
                }
              }
              // Collect star re-exports: export * from '...'
              // These re-export all named exports from the source module.
              // For stubbed modules, we need to scan the re-exported module
              // to find its exports and register them under the stubbed specifier.
              for (const m of code.matchAll(/export\s+\*\s+from\s+['"](.*?)['"]/g)) {
                const specifier = m[1]
                if (isStubbedSpecifier(specifier)) {
                  // The re-exported module might itself be stubbed, so we need
                  // to find its exports. Parse the relative path and scan it.
                  const reexportPath = pathMod.resolve(fileDir, specifier)
                  const reexportBase = reexportPath.replace(/\.js$/, '')
                  const candidates = [
                    `${reexportBase}.ts`,
                    `${reexportBase}.tsx`,
                    reexportPath,
                    `${reexportPath}.ts`,
                    `${reexportPath}.tsx`,
                  ]
                  for (const candidate of candidates) {
                    if (fs.existsSync(candidate)) {
                      const reexportCode = fs.readFileSync(candidate, 'utf-8')
                        .replace(/\/\*[\s\S]*?\*\//g, '')
                        .replace(/\/\/.*$/gm, '')
                      // Collect exports from the re-exported module
                      for (const exp of reexportCode.matchAll(/export\s+(?:const|let|var|function|class|type|interface)\s+(\w+)/g)) {
                        register(specifier, exp[1])
                      }
                      for (const exp of reexportCode.matchAll(/export\s+\{([^}]*)\}/g)) {
                        register(specifier, exp[1])
                      }
                      break
                    }
                  }
                }
              }
            }
          }
          walk(srcDir)
        }
        scanSdkStubImports()

        // Special default exports for known modules
        const defaultExportOverrides: Record<string, string> = {
          'stringWidth': '(s) => s?.length || 0',
          'wrapAnsi': '(s) => s',
          'instances': 'new Map()',
          'selectableUserMessagesFilter': '() => true',
          'messagesAfterAreOnlySynthetic': '() => false',
          'SandboxManager': 'class { static isSupportedPlatform = () => false; static create = noop; static Version = \'\'; static annotateStderrWithSandboxFailures = (_command, stderr) => stderr; }',
          'SandboxRuntimeConfigSchema': '{ parse: noop }',
          'SandboxViolationStore': 'null',
          'BaseSandboxManager': 'class { static isSupportedPlatform = () => false; static annotateStderrWithSandboxFailures = (_command, stderr) => stderr; }',
          'ExportResultCode': '{ SUCCESS: 0, FAILED: 1 }',
          'linkifyUrlsInText': '(s) => s',
        }

        build.onLoad({ filter: /.*/, namespace: 'sdk-missing-stub' }, (args) => {
          const names = sdkStubExports.get(args.path) ?? new Set()
          const parts: string[] = []
          for (const n of names) {
            if (n === 'default') continue // handled by `export default noop` below
            const val = defaultExportOverrides[n] ?? 'noop'
            parts.push(`export const ${n} = ${val};`)
          }
          return {
            contents: `
const noop = () => null;
export default noop;
export const __stub = true;
${parts.join('\n')}
`,
            loader: 'js',
          }
        })
      },
    },
  ],
})

if (!sdkResult.success) {
  console.error('SDK build failed:')
  for (const log of sdkResult.logs) {
    console.error(log)
  }
  process.exitCode = 1
} else {
  console.log(`✓ Built SDK bundle → dist/sdk.mjs`)
}

} finally {
  console.log(`  🔄 feature-flags: transformed ${featureFlagTransformedFiles.size} files during bundling`)
}

// ── Ship the Windows Python Bridge (standalone, not bundled into cli) ──
// bridge.py is a standalone subprocess script (spawned by bridgeClient.ts), not
// part of the CLI module graph, so dist/ must ship it verbatim alongside the
// CLI bundle. It is copied rather than compiled: it is Python, and the previous
// JS/koffi port could not load its native addon (abort during module init),
// which made every capture call fail.
const BRIDGE_PY_SRC = './src/utils/computerUse/win32/bridge.py'
const BRIDGE_PY_DEST = './dist/computerUse/bridge.py'
console.log('Copying bridge.py → dist/computerUse/bridge.py...')
try {
  mkdirSync('./dist/computerUse', { recursive: true })
  await Bun.write(BRIDGE_PY_DEST, Bun.file(BRIDGE_PY_SRC))
  console.log(`✓ Copied Windows bridge → dist/computerUse/bridge.py`)
} catch (err) {
  console.error('Bridge copy failed:', err)
  process.exitCode = 1
}

// ── Validate SDK bundle for React/Ink leakage ──────────────────────────────
if (sdkResult?.success) {
  const sdkBundle = readFileSync('./dist/sdk.mjs', 'utf-8')
  // Patterns that indicate React/Ink code leaked into the SDK bundle.
  const reactInkPatterns = [
    /from\s+["']react["']/,               // direct react import
    /from\s+["']ink["']/,                 // direct ink import
    /from\s+["']react\/jsx-dev-runtime["']/, // JSX runtime (must be stubbed, not external)
  ]
  const leaks: string[] = []
  for (const pattern of reactInkPatterns) {
    const match = sdkBundle.match(pattern)
    if (match) leaks.push(match[0])
  }
  if (leaks.length > 0) {
    console.error(`\n❌ SDK bundle contains React/Ink imports (must be stubbed):`)
    for (const leak of leaks) console.error(`   - ${leak}`)
    process.exitCode = 1
  } else {
    console.log(`✓ SDK bundle: no React/Ink leakage detected`)
  }
}

// ── Validate external lists ──────────────────────────────────────────────
if (result?.success && sdkResult?.success) {
  console.log('\nValidating external lists...')
  const validation = Bun.spawnSync(['bun', 'run', 'scripts/validate-externals.ts'], {
    stdout: 'inherit',
    stderr: 'inherit',
  })
  if (validation.exitCode !== 0) {
    process.exitCode = 1
  }
}

// ── Guard: no unexpected missing-module stubs in the shipped CLI bundle ─────
// The missing-import scanner above stubs any unresolved relative import to a
// noop default export. That is correct for a require behind a DISABLED feature
// flag: the gated branch is dead-code-eliminated and the stub never reaches the
// bundle. But when a flag is ENABLED, its gated require becomes live and the
// stub silently degrades a real module to `() => null` — a named export (e.g. a
// React component) then resolves to `undefined` and crashes the first time that
// path runs. SnipBoundaryMessage shipped exactly this way (PR #1407): the build
// passed, smoke passed, unit tests passed, and the UI crashed on the first snip.
//
// This guard is a COARSE TRIPWIRE, not proof of reachability. A
// `missing-module-stub:` marker in dist/cli.mjs does NOT by itself prove the
// stub is reachable or invoked. The scanner (since #1399) keys missing modules
// per importer, so a marker means *that* importer resolved to a stub — but the
// marker can still sit on a path that never actually runs (e.g. a flag-gated
// require that is enabled yet whose code path is not exercised).
// So treat a flagged stub as "inspect this", not "confirmed runtime crash".
// What the guard reliably catches is a NEW stub appearing where none was
// expected — the regression class above — which is worth a human look before it
// ships. Fail on any marker that is not explicitly grandfathered below.
if (result?.success) {
  // Pre-existing stubs grandfathered when this guard was introduced. Each is a
  // marker the scanner emitted before this guard existed; each sits behind an
  // enabled flag and is latent degrade-on-use debt whose source is not mirrored
  // in this tree — the list is a baseline to detect new regressions, not an
  // assertion that every entry is a live crash. Do NOT add entries here to
  // silence the guard for new code — add the real source module, or gate the
  // path so it is not reachable when the module is absent. An entry here is a
  // known item to revisit, not a blessing that the stub is safe.
  // Entries are repo-relative paths from `src/` onward, without extension — the
  // same shape canonicalStub() produces, so the allowlist reads as the key.
  const ACCEPTABLE_RUNTIME_STUBS = new Set<string>([
    // Dynamically-imported cloud SDKs behind feature gates (never live in OSS build)
    '@aws-sdk/credential-provider-node',
    '@smithy/core',
    '@smithy/node-http-handler',
  ])

  // Stub markers are not byte-stable across build hosts: the per-importer
  // scanner records each stub as the resolved absolute source path, which
  // differs only by the repo-root prefix (`/home/ubuntu/.../gakrcli` locally
  // vs `/home/runner/work/gakrcli/gakrcli` on CI) and by separator on Windows.
  // Diffing raw text made CI fail on already-allowlisted stubs and report them
  // stale. canonicalStub() keys on the repo-relative path from `src/` onward
  // without extension: stable across hosts yet still path-specific, so a stub
  // named `constants.ts` in one directory cannot mask a different
  // `constants.ts` somewhere else (a basename-only key would). Both live in
  // stubMarkerGuard.ts so the marker parsing is unit-tested against synthetic
  // bundle text — including Windows paths containing spaces, which the previous
  // inline `(\S+)` pattern truncated at the first space.
  const acceptableCanonical = new Set(
    [...ACCEPTABLE_RUNTIME_STUBS].map(canonicalStub),
  )

  const bundleText = await Bun.file('dist/cli.mjs').text()
  // canonical key -> raw marker text (kept for human-readable diagnostics)
  const stubbed = collectBundleStubs(bundleText)
  const unexpected = [...stubbed]
    .filter(([key]) => !acceptableCanonical.has(key))
    .map(([, raw]) => raw)
    .sort()
  const staleAllowlist = [...ACCEPTABLE_RUNTIME_STUBS]
    .filter(s => !stubbed.has(canonicalStub(s)))
    .sort()

  if (unexpected.length > 0) {
    console.error(
      '\n✗ Build guard: new missing-module stub(s) in the CLI bundle (inspect before shipping):',
    )
    for (const s of unexpected) console.error(`    ${s}`)
    console.error(
      '  An unresolved relative import was stubbed to a noop default export. If a feature flag\n' +
        '  made this require live but its source module is absent, named exports become undefined\n' +
        '  and crash on first use — add the real source module, or gate the path so it is\n' +
        '  unreachable when the module is missing. If instead the stub sits on a path that\n' +
        '  never runs, confirm that and add the repo-relative path (from src/, no extension)\n' +
        '  to ACCEPTABLE_RUNTIME_STUBS in scripts/build.ts with justification.',
    )
    process.exitCode = 1
  } else {
    console.log(`✓ Bundle guard: no unexpected missing-module stubs`)
  }

  // Keep the allowlist honest: a grandfathered entry that no longer appears
  // means the path was fixed or removed — drop it so the list reflects reality.
  if (staleAllowlist.length > 0) {
    console.warn(
      '\n⚠ Build guard: ACCEPTABLE_RUNTIME_STUBS has stale entries no longer in the bundle ' +
        '(remove them):',
    )
    for (const s of staleAllowlist) console.warn(`    ${s}`)
  }
}
