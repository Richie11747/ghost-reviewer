---
name: learn
description: Learn this team's unwritten coding rules, from the review comments on recently merged GitHub pull requests and/or from the conventions the code itself already follows (--from-code), and write them to .claude/ghost/rules.md and rules.json. Incremental on re-runs.
argument-hint: "[--prs N] [--full] [--repo owner/name] | --from-code [--max-files N] [--only <glob>] | --all"
disable-model-invocation: true
allowed-tools: Bash(node *) Read Write Glob
---

# /ghost:learn

You are turning a team's history into a short list of evidence-backed rules that developers (and Claude)
follow when they write code here. There are two sources:

- **PR reviews** (default): what reviewers keep asking for. Steps 1-4 below.
- **The code itself** (`--from-code`): the conventions the codebase already follows consistently, so new code
  looks like the team wrote it. Section "Learning from the code" below. Use it when the user asks, when the repo
  has no GitHub remote or little review history, or together with reviews via `--all`.

A deterministic CLI does all file and GitHub access, noise filtering, verification, merging and bookkeeping.
Your job is only the judgement: spotting the conventions and naming them well.

The CLI is `node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs"` (below: `ghost`). Run it from the repository root.

**Pick the mode from `$ARGUMENTS`:** `--from-code` → only "Learning from the code". `--all` → steps 1-3 (without
`--all` in the fetch arguments), then "Learning from the code", then step 4 once. Otherwise steps 1-4. If fetch
fails because there is no GitHub remote, no `gh` login or no merged PRs, say so and offer `/ghost:learn --from-code`.

## 1. Fetch

Run:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs" fetch $ARGUMENTS
```

It prints progress on stderr and a JSON summary on stdout. If it exits non-zero, show the user the
`ghost:` error and hint verbatim and stop. Do not try to work around missing `gh`, auth or GitHub remotes.

If `batches` is empty, nothing new needs clustering: say the rules are up to date (mention how many PRs
were checked) and skip to step 4.

## 2. Load existing rules

```
node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs" rules --index
```

This is the list of rule ids you must reuse when a comment fits an existing theme.

## 3. Cluster each batch, one at a time

For each batch file listed in `batches` (in order):

1. Read the batch file. Each entry is `[comment-id] PR#n @reviewer path`, the comment, then `|` lines of
   the code it was attached to.
2. Group the comments into **themes: recurring, generalizable conventions** the team enforces. Good themes:
   "Use `pytest.raises` as a context manager", "Public functions need type hints", "Don't log secrets".
   Not themes: one-off bug reports about specific logic, questions that were simply answered, merge/process
   chatter, praise. Leave those comments out entirely (it's fine to leave most comments out).
3. Prefer `update` of an existing rule id over `create`. Only create when no existing rule fits.
   Never create two rules for the same idea.
4. Write the result with the Write tool to `<clustersDir>/<batch-number>.json`, where `clustersDir` comes
   from the fetch summary (it is outside the repo on purpose: `.claude/` is a protected path):

```json
{
  "ops": [
    {
      "op": "create",
      "id": "kebab-case-id",
      "title": "Imperative rule, max ~60 chars",
      "description": "One or two sentences: what to do and why, phrased as the team's convention.",
      "globs": ["src/api/**/*.py"],
      "commentIds": ["c_123", "r_456"],
      "code": { "bad": "short snippet the reviewers objected to", "good": "what they asked for instead" }
    },
    { "op": "update", "id": "existing-rule-id", "commentIds": ["c_789"] }
  ]
}
```

   - `commentIds`: only ids that appear in this batch. Every id must genuinely express the rule.
   - `globs`: the files the rule applies to. Generalize from the comment paths (`src/api/**`, `**/*.py`,
     `tests/**`); use `["**"]` for repo-wide rules. Omit to let the CLI derive them.
   - `code`: include only when the `|` diff lines or a ```suggestion``` block let you derive a real
     bad/good pair (keep each under ~6 lines). Never invent APIs the code doesn't show.
   - Single-comment themes are allowed: they are stored as *candidates* and become active once a
     reviewer raises the same point again in a later run.

5. Merge it:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs" merge "<clustersDir>/<batch-number>.json" --batch "<batch-file>"
```

   If it reports a validation error, fix the JSON and run merge again. The merge is idempotent.
6. Before the next batch, re-run `rules --index` so new rules from this batch are reused.

Do not re-read batches you have already merged. If a batch has no themes, write `{"ops": []}` and merge it
anyway so it is marked done.

## Learning from the code

### A. Scan

```
node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs" scan [--max-files N] [--only <glob>]
```

Pass on `--max-files` / `--only` if the user gave them. It reads tracked, hand-written source files (no vendored,
generated, minified or build output), takes a stratified sample so every area and language is represented, and
prints a JSON summary with `batches` and `clustersDir`. On a `ghost:` error show it with its hint and stop.

Before the batches, read the repo's formatter and linter configs if present (`.editorconfig`, `.prettierrc*`,
`eslint.config.*`/`.eslintrc*`, `ruff.toml`/`pyproject.toml [tool.ruff]`, `.golangci.yml`, `rustfmt.toml`,
`.rubocop.yml`, `tsconfig.json`): whatever those tools already enforce is **not** a rule, don't repeat it.

Then run `rules --index` (step 2) so existing rules are reused.

### B. Find conventions, one batch at a time

Each batch shows files as `=== [f_012] path (N lines)` followed by numbered lines. Look for **conventions a new
team member, or Claude, would likely get wrong without being told**, which the code follows consistently.
Good conventions:

- project-specific helpers and wrappers to use instead of the raw API (`use httpClient() from lib/http, not fetch`,
  `log via logger.child(...)`, `raise AppError subclasses`, `return Result`),
- error handling, validation, logging, configuration and dependency-injection patterns,
- naming that a formatter doesn't enforce (file names, test names, hook/handler/service suffixes, constants),
- module structure and layering (handlers call services, never the DB; one component per file; barrel exports),
- test structure (framework, fixtures/factories, naming, where tests live, how mocks are made),
- typing strictness, async style, import style (absolute aliases vs relative) where the code is consistent.

Not conventions: language basics, anything a formatter/linter config already enforces, one-off code, patterns
seen in fewer than ~3 files, and things the code does inconsistently (when the code is split, say nothing).

Write the ops to `<clustersDir>/code-<batch-number>.json` with the Write tool, same format as step 3, but with
`codeRefs` instead of `commentIds`:

```json
{
  "ops": [
    {
      "op": "create",
      "id": "handlers-return-result",
      "title": "Handlers return Result instead of throwing",
      "description": "API handlers return fail(...) from lib/result rather than throwing, so errors map to HTTP status in one place.",
      "globs": ["src/api/**/*.ts"],
      "codeRefs": ["src/api/users.ts:42", "src/api/orders.ts:17", "src/api/billing.ts:9"],
      "code": { "good": "return fail(new NotFound(id));" },
      "check": { "forbid": "^\\s*throw new \\w*Error\\(", "message": "Return fail(...) from lib/result instead of throwing in a handler." }
    },
    { "op": "update", "id": "existing-rule-id", "codeRefs": ["src/api/users.ts:88"] }
  ]
}
```

- `codeRefs`: `path:line` of lines in this batch that clearly show the convention, **one per file**, as many
  files as show it (at least 3 for a new rule). Only paths and line numbers exactly as shown in the batch: the
  CLI rejects anything the scan didn't read.
- `code.good`: copy a short real snippet (under ~6 lines) from the batch. Add `code.bad` only when the
  alternative is obvious and the description says why it's avoided.
- Prefer `update` when an existing rule (from reviews or an earlier batch) already covers the convention: code
  evidence then backs up what reviewers asked for.
- `check` (optional, **add one whenever a regex can tell good code from bad reliably**): makes the rule
  enforceable without a model, on every edit, push and CI run. Exactly one of:
  - `"forbid": "<regex>"`: an added line matching it is a violation (e.g. `"\\bconsole\\.log\\("`,
    `"^\\s*import .* from '\\.\\./\\.\\./"`, `"\\brequests\\.(get|post)\\("`),
  - `"require": "<regex>"`: a **new** file whose content doesn't match it is a violation (e.g.
    `"^from __future__ import annotations$"`, `"^// SPDX-License-Identifier:"`).
  Optional `"message"` (what to do instead), `"ignoreCase": true`. JavaScript regex, multiline for `require`,
  under 300 chars, must not match an empty string, no nested quantifiers. Keep it narrow: it should match the
  anti-pattern, not the convention's legitimate neighbours (a forbid on `print\\(` must not hit `pprint(`).
  Don't invent checks for conventions a regex can't capture (layering, naming intent): leave `check` out.
  The CLI measures every check against the repo's existing files: only checks that ≥ 95% of matching files
  already satisfy become **enforced** (errors); the rest stay advisory. The merge output lists each check's
  severity and conformance under `checks`, and rejected ones under `badChecks` (fix and re-merge those).
- `title` is an imperative instruction a developer can follow; `description` says what to do and why it helps.

Merge each file like in step 3 (`merge "<clustersDir>/code-<n>.json" --batch "<batch-file>"`), fix and re-run
on validation errors, and re-run `rules --index` before the next batch. A convention becomes **active** once
it is followed in 3 distinct files (configurable as `minCodeFiles`); with fewer it stays a candidate.

## 4. Report

Read `.claude/ghost/rules.md` and give the user a short summary:
- what was learned from: PRs scanned and comments kept vs filtered (fetch summary), and/or source files read
  and languages (scan summary),
- number of active rules and candidates,
- the top 5 rules by weight, each with its evidence (occurrences and main reviewer, or how many files follow it),
- how many rules got an automatic check, and how many of those are enforced vs advisory; if any are enforced,
  suggest `/ghost:enforce install` (pre-push hook) and the CI workflow from `/ghost:enforce ci`,
- next steps: commit `.claude/ghost/rules.json` and `rules.md` so the whole team shares them; run
  `/ghost:review` before pushing; `/ghost:stats` for the team overview.
