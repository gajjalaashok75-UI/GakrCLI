# Code Mode (experimental)

Code Mode replaces the direct file, shell, and agent tools with a single `REPL`
tool. Instead of one tool call per action, the model submits JavaScript that
calls those tools as functions inside an isolated QuickJS runtime, and only the
script's return value comes back into the conversation.

Source: `src/tools/REPLTool/` (`constants.ts`, `prompt.ts`, `innerToolRunner.ts`,
`quickjsRuntime.ts`, `serialization.ts`), wired in `src/tools.ts`.

## Why it exists

Every direct tool call costs a round trip and two messages of context (the call
and the result). A script that makes ten calls costs one message. Intermediate
output — a grep hit list, a file body, a test log — stays inside the sandbox
unless the script returns it.

The permissions model does not change: each call inside the script goes through
`runToolUse` with the same `CanUseToolFn`, so allow/ask/deny rules, the sandbox
decision, and the approval dialog all still apply.

## Enabling it

```bash
# POSIX shell
GAKR_CODE_EXPERIMENTAL_CODE_MODE=1 gakrcli

# PowerShell
$env:GAKR_CODE_EXPERIMENTAL_CODE_MODE = "1"; gakrcli
```

`CODE_MODE_ENV_VAR` is `GAKR_CODE_EXPERIMENTAL_CODE_MODE`
(`src/utils/managedEnvConstants.ts`).

Rules enforced by `resolveCodeModeEnablement()`:

- Only interactive CLI sessions: `isInteractive` must be true and the entrypoint
  must be `cli`. `--print`, the SDK, and other programmatic entrypoints always
  run with direct tools.
- Accepted sources are the process environment captured **before** settings env
  is applied, plus user-level settings `env`. Project and local settings are
  filtered out, so a checked-out repository cannot turn the mode on.
- An explicitly falsy value (`isEnvDefinedFalsy`) in either accepted source wins
  over a truthy value in the other.
- Legacy names (`GAKR_CODE_REPL`, `GAKR_REPL_MODE`) and `USER_TYPE=ant` have no
  effect.
- On Windows, settings keys are matched case-insensitively and the last matching
  key supplies the value.

Activation is session-stable: it is resolved once at startup
(`setReplModeEnabledForSession`). The first activation with the flag on shows a
consent notice (`shouldShowCodeModeConsent`); acknowledging it persists
`hasAcknowledgedCodeMode` in the global config, so later sessions skip the
prompt.

### Resuming

A Code Mode session can only be resumed while the flag is enabled. Otherwise
resume refuses it with `CODE_MODE_RESUME_GUIDANCE`, because a transcript whose
work happened inside scripts would replay against a direct-tool inventory.

## The REPL tool

Input (`REPLTool.ts`):

| Field | Type | Notes |
| --- | --- | --- |
| `code` | string, 1..100000 chars | JavaScript to execute in the isolated foreground REPL runtime. |

Each call returns the tool's normal output object, serialized through
`serializeBridgeValue` with attachment payloads omitted. A script therefore
reads the same shapes a direct call would produce — for example
`result.file.content` from `Read`, `found.filenames` from `Glob`, `tests.stdout`
from `Bash`. A failed inner call throws in the guest.

Ergonomic aliases installed inside the guest (`REPL_ERGONOMIC_ALIASES`):

| Tool | Function name |
| --- | --- |
| `Read` | `read` |
| `Write` | `write` |
| `Edit` | `edit` |
| `Glob` | `glob` |
| `Grep` | `grep` |
| `Bash` | `bash` |
| `NotebookEdit` | `notebookEdit` |
| `PowerShell` | `powerShell` |
| `Agent` | `agent` |

Canonical names stay the tool identity; the aliases only affect the guest. MCP
tools are callable too.

### Tool output

`status` (`completed` | `error` | `timeout` | `aborted`), `result`, `stdout`,
`stderr`, `durationMs`, `toolsUsed`, and `residualInnerWork`. Large results are
persisted to disk (`persistedOutputPath`, size, preview, truncation flags) rather
than returned inline.

## Resource caps

`DEFAULT_REPL_RESOURCE_CAPS` in `innerToolRunner.ts`:

| Cap | Value |
| --- | --- |
| Concurrent inner calls | 8 |
| Total inner calls per script | 100 |
| Mutating calls | 50 |
| Shell calls (`Bash` / `PowerShell`) | 25 |
| `Agent` calls | 5 |

Exceeding a cap fails the script terminally (`ReplResourceCapError`). Script
timeout is 10 minutes (`REPL_TIMEOUT_MS`).

## What is not available inside a script

`REPL_EXCLUDED_TOOLS` keeps session-controlling tools direct: `REPL`, `Skill`,
`TodoWrite`, `TaskCreate`, `TaskGet`, `TaskUpdate`, `TaskList`, `TaskOutput`,
`TaskStop`, `EnterPlanMode`, `ExitPlanMode`, `EnterWorktree`, `ExitWorktree`,
`AskUserQuestion`.

`validateReplForegroundOnlyInput()` additionally rejects:

- `run_in_background` on any non-MCP tool (scripts are foreground-only);
- `Agent` overrides `name`, `team_name`, `mode`, `isolation`, and `model`.

Context modifiers from inner calls are not replayed: they are deliberately
suppressed so one script cannot change permissions or memory outside its own
transaction.

## Error hints

When a REPL-only tool name is called directly, `getReplOnlyToolUnavailableHint()`
returns an `"X" is not a direct tool in Code Mode` suffix pointing the model at
the REPL form instead of guessing.

## Tests

`constants.test.ts`, `innerToolRunner.test.ts`, `quickjsRuntime.test.ts`,
`serialization.test.ts`, `outputPersistence.test.ts`, `REPLTool.test.ts`,
`primitiveTools.test.ts`, `toolWrappers.test.ts`, `prompt.test.ts`, and
`UI.test.tsx` in `src/tools/REPLTool/`. Mode-resume and transcript handling is
covered by `src/screens/replResumeToolPool.test.ts`,
`src/utils/sessionRestore.test.ts`, `src/utils/conversationRecovery.test.ts`, and
`src/constants/prompts.codeMode.test.ts`.
