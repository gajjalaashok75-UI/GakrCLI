/**
 * Phase 1 verification: integration is reproducible from a clean checkout.
 *
 * Run: bun run scripts/verify-integration.ts
 */
import { existsSync } from 'fs'
import * as path from 'path'

let pass = 0
let fail = 0
const failures: string[] = []

function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    pass++
    console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    fail++
    failures.push(name)
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const root = path.resolve(import.meta.dir, '..')

console.log('\n── Phase 1: integration ──────────────────────────────────────')

// 1. The computer-use packages live in src/, so a clean checkout has them and
//    the bundle guard and the Bun-globals guard both cover them.
for (const rel of [
  'src/services/mcp/computerUse/index.ts',
  'src/services/mcp/computerUse/tools.ts',
  'src/services/mcp/computerUse/native/swift/index.ts',
  'src/services/mcp/computerUse/native/input/index.ts',
]) {
  check(`${rel} present`, existsSync(path.join(root, rel)))
}

// 2. They are plain source now, not file: dependencies, and no stale copy is
//    left in vendor/ for the build to pick up by accident.
const pkg = await Bun.file(path.join(root, 'package.json')).json()
const staleDeps = Object.keys(pkg.dependencies ?? {}).filter(name =>
  name.includes('computerUse') || name.includes('computer-use'),
)
check('no computer-use file: dependencies left', staleDeps.length === 0, staleDeps.join(', '))
for (const pkgName of ['computer-use-mcp', 'computer-use-swift', 'computer-use-input']) {
  check(`vendor/${pkgName} removed`, !existsSync(path.join(root, 'vendor', pkgName)))
}

// 3. The host adapter imports the in-src server, not a package specifier.
const bundled = await Bun.file(
  path.join(root, 'src/services/mcp/bundled/computerUse.ts'),
).text()
check(
  'bundled/computerUse.ts points at the in-src server',
  bundled.includes('services/mcp/computerUse'),
  '',
)

// 4. The server is in-process: the bundle must contain it and no out-of-process
//    bridge script is expected (there is no bridge.ts any more).
const bundlePath = path.join(root, 'dist', 'cli.mjs')
if (existsSync(bundlePath)) {
  const bundle = await Bun.file(bundlePath).text()
  const leaked = bundle.match(new RegExp(`${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/src`, 'g'))
  check('no hardcoded src absolute paths in bundle', !leaked, leaked ? `${leaked.length} occurrences` : '')
  check('bundle carries the in-process computer-use server', bundle.includes('computerUse'))
} else {
  check('dist/cli.mjs exists', false, 'run `bun run build` first')
}

console.log(`\n  ${pass} passed, ${fail} failed\n`)
if (fail > 0) {
  console.error('  Failures:')
  for (const f of failures) console.error(`   - ${f}`)
  process.exit(1)
}

function loaded(p: string | null): boolean {
  return typeof p === 'string' && p.length > 0
}