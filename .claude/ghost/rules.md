# Team review rules: ghost

> Learned by [ghost-reviewer](https://github.com/Richie11747/ghost-reviewer) from 34 source files. Generated 2026-12-10. Edit `rules.json` (or set `"status": "muted"`) to adjust; re-run `/ghost:learn` to update.

**4 active rules**, ranked by weight (recent comments from more reviewers, and conventions followed across more files, count more).

### 1. Import Node built-ins with the node: prefix

`node-prefixed-builtins` · weight **1.25** · followed in 5 files of the code

**Applies to:** `src/**/*.ts`, `test/**/*.ts`

Every built-in module is imported as node:fs, node:path, node:child_process... never the bare name.

**Automatic check:** forbids `from ["'](fs|fs/promises|path|os|child_process|url|util|crypto|stream|events|assert|readline)["']` in added lines · **enforced** (blocks edits, pushes and CI) · 100% of 32 existing files conform (2026-12-10)

In the code:
- `src/cli.ts:2`: `import { existsSync, readFileSync, rmSync } from "node:fs";`
- `src/diff.ts:1`: `import { readFileSync, statSync } from "node:fs";`
- `src/exec.ts:1`: `import { spawn } from "node:child_process";`

### 2. Throw GhostError, not Error

`throw-ghost-error` · weight **1.25** · followed in 5 files of the code

**Applies to:** `src/**/*.ts`

User-facing failures are thrown as GhostError(message, hint) from src/types.ts so the CLI prints a clean message with a fix hint and exits 2. Plain Error is never thrown in src.

**Automatic check:** forbids `\bthrow new Error\(` in added lines · **enforced** (blocks edits, pushes and CI) · 100% of 20 existing files conform (2026-12-10)

In the code:
- `src/cli.ts:72`: `if (!Number.isFinite(n) || n <= 0) throw new GhostError("bad-flag", '--${name} must be a positive integer, got "${String(v)}".');`
- `src/enforce.ts:78`: `if (top.code !== 0) throw new GhostError("not-a-repo", "Not inside a git repository.", "Run ghost-reviewer from your project folder.");`
- `src/merge.ts:91`: `throw new GhostError(`

### 3. Tests use node:test with node:assert/strict

`tests-use-strict-assert` · weight **1** · followed in 4 files of the code

**Applies to:** `test/**/*.test.ts`

Every test file imports test from node:test and assert from node:assert/strict; no test framework dependency.

**Automatic check:** new files must match `^import assert from "node:assert/strict";$` · **enforced** (blocks edits, pushes and CI) · 100% of 12 existing files conform (2026-12-10)

In the code:
- `test/hook.test.ts:2`: `import assert from "node:assert/strict";`
- `test/check.test.ts:2`: `import assert from "node:assert/strict";`
- `test/merge.test.ts:2`: `import assert from "node:assert/strict";`

### 4. No console.* in library code

`no-console-in-src` · weight **0.75** · followed in 3 files of the code

**Applies to:** `src/**/*.ts`

Output goes through process.stdout.write / process.stderr.write (or log() from github.ts) so stdout stays machine-readable JSON and hooks stay quiet.

**Automatic check:** forbids `\bconsole\.(log|info|debug|warn|error)\(` in added lines · **enforced** (blocks edits, pushes and CI) · 100% of 20 existing files conform (2026-12-10)

In the code:
- `src/cli.ts:175`: `process.stdout.write(`
- `src/github.ts:6`: `export const log = (msg: string) => process.stderr.write('ghost: ${msg}\n');`
- `src/hook.ts:254`: `if (out) process.stdout.write(out);`
